"""EIP-712 typed data hashing, the way viem's `hashTypedData` does it (checked by the shared vectors).

Typed data is a dict like viem's: `{'domain': {...}, 'types': {...}, 'primaryType': 'Mail', 'message': {...}}`. When
`types` has no `EIP712Domain`, it is made from the domain fields present, in the order name, version, chainId,
verifyingContract, salt. Integers are ints or decimal strings.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from . import abi
from .hexbytes import from_hex, keccak256

Field = tuple[str, str]
Types = dict[str, list[Field]]

_DOMAIN_FIELDS: tuple[Field, ...] = (
    ('name', 'string'),
    ('version', 'string'),
    ('chainId', 'uint256'),
    ('verifyingContract', 'address'),
    ('salt', 'bytes32'),
)
_STRUCT_NAME = re.compile(r'^[A-Za-z_$][A-Za-z0-9_$]*$')


def domain_types(domain: Mapping[str, object]) -> list[Field]:
    # As viem's `getTypesForEIP712Domain`: a field is in the domain whenever it is present (not None), '' included
    # (AG9 S8). A value of the wrong kind then fails in the encoder instead of being dropped from the hash.
    return [(name, type_name) for name, type_name in _DOMAIN_FIELDS if domain.get(name) is not None]


def parse_types(raw: object) -> Types:
    if not isinstance(raw, Mapping):
        raise ValueError('typed data needs "types": a dict of struct name → fields')
    types: Types = {}
    for name, fields in raw.items():
        if not isinstance(name, str) or _STRUCT_NAME.fullmatch(name) is None:
            raise ValueError('a typed-data struct name must be an identifier')
        if not isinstance(fields, Sequence) or isinstance(fields, str):
            raise ValueError(f'typed-data struct {name} must be a list of fields')
        parsed: list[Field] = []
        for field in fields:
            if not isinstance(field, Mapping):
                raise ValueError(f'a field of {name} must be {{"name": …, "type": …}}')
            field_name, field_type = field.get('name'), field.get('type')
            if not isinstance(field_name, str) or not isinstance(field_type, str):
                raise ValueError(f'a field of {name} must be {{"name": …, "type": …}}')
            parsed.append((field_name, field_type))
        types[name] = parsed
    return types


def _base(type_name: str) -> str:
    return type_name.split('[', 1)[0]


def _dependencies(primary: str, types: Types, found: list[str]) -> list[str]:
    if primary in found or primary not in types:
        return found
    found.append(primary)
    for _, field_type in types[primary]:
        _dependencies(_base(field_type), types, found)
    return found


def encode_type(primary: str, types: Types) -> str:
    deps = _dependencies(primary, types, [])
    ordered = [primary, *sorted(d for d in deps if d != primary)]
    return ''.join(f'{name}({",".join(f"{t} {n}" for n, t in types[name])})' for name in ordered)


def _encode_field(type_name: str, value: object, types: Types, what: str) -> bytes:
    if type_name in types:
        if not isinstance(value, Mapping):
            raise ValueError(f'{what} must be a dict ({type_name})')
        return hash_struct(type_name, value, types)
    if type_name.endswith(']'):
        inner = type_name[: type_name.rindex('[')]
        length = type_name[type_name.rindex('[') + 1 : -1]
        if not isinstance(value, list | tuple):
            raise ValueError(f'{what} must be a list ({type_name})')
        if length != '' and len(value) != int(length):
            raise ValueError(f'{what} must have exactly {length} items')
        return keccak256(b''.join(_encode_field(inner, v, types, f'{what}[{i}]') for i, v in enumerate(value)))
    if type_name == 'string':
        if not isinstance(value, str):
            raise ValueError(f'{what} must be a string')
        return keccak256(value.encode('utf-8'))
    if type_name == 'bytes':
        return keccak256(bytes(value) if isinstance(value, bytes | bytearray) else from_hex(value, what))
    return abi.encode([abi.parse_type(type_name)], [value])


def hash_struct(primary: str, data: Mapping[str, object], types: Types) -> bytes:
    if primary not in types:
        raise ValueError(f'typed data has no struct {primary}')
    encoded = [keccak256(encode_type(primary, types).encode())]
    for name, type_name in types[primary]:
        if name not in data:
            raise ValueError(f'typed data {primary} is missing its field {name}')
        encoded.append(_encode_field(type_name, data[name], types, f'{primary}.{name}'))
    return keccak256(b''.join(encoded))


def hash_typed_data(typed_data: Mapping[str, object]) -> bytes:
    if not isinstance(typed_data, Mapping):
        raise ValueError('typed data is a dict with domain, types, primaryType and message')
    domain = typed_data.get('domain', {})
    if domain is None:
        domain = {}
    if not isinstance(domain, Mapping):
        raise ValueError('typed data "domain" must be a dict')
    primary = typed_data.get('primaryType')
    if not isinstance(primary, str):
        raise ValueError('typed data needs "primaryType"')
    types = parse_types(typed_data.get('types'))
    if 'EIP712Domain' not in types:
        types['EIP712Domain'] = domain_types(domain)
    parts = [b'\x19\x01', hash_struct('EIP712Domain', domain, types)]
    if primary != 'EIP712Domain':
        message = typed_data.get('message')
        if not isinstance(message, Mapping):
            raise ValueError('typed data "message" must be a dict')
        parts.append(hash_struct(primary, message, types))
    return keccak256(b''.join(parts))

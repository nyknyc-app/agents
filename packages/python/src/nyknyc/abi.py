"""Solidity ABI encoding (the standard head/tail layout), written here instead of pulling eth-abi's tree (CLAUDE.md "Why
these dependencies"). Every byte is checked against viem's `encodeAbiParameters` / `encodeFunctionData` through the
shared vectors (tests/fixtures/agent-vectors.json).

Values: an int (or a decimal string, never a float or a bool) for integers, a checksummed or one-case address string,
`bool`, `bytes` or 0x-hex for bytes, `str` for strings, a list or tuple for arrays, and for tuples a list in component
order or a dict by component name. Anything else raises ValueError naming the parameter, never echoing a long value.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from .hexbytes import address as parse_address
from .hexbytes import checksum_address, from_hex, keccak256

Kind = Literal['uint', 'int', 'address', 'bool', 'fixed-bytes', 'bytes', 'string', 'array', 'tuple']

_ARRAY = re.compile(r'^(.+)\[([0-9]*)\]$')
_INT = re.compile(r'^(u?)int([0-9]*)$')
_FIXED_BYTES = re.compile(r'^bytes([0-9]+)$')
_DECIMAL = re.compile(r'^-?[0-9]{1,80}$')
_NAME = re.compile(r'^[A-Za-z_$][A-Za-z0-9_$]*$')


@dataclass(frozen=True)
class AbiType:
    kind: Kind
    #: bits for (u)int, bytes for fixed bytes
    size: int = 0
    inner: AbiType | None = None
    #: a fixed array's length; None for a dynamic array
    length: int | None = None
    components: tuple[AbiType, ...] = ()
    names: tuple[str, ...] = ()

    @property
    def dynamic(self) -> bool:
        if self.kind in ('bytes', 'string'):
            return True
        if self.kind == 'array':
            assert self.inner is not None
            return self.length is None or self.inner.dynamic
        if self.kind == 'tuple':
            return any(c.dynamic for c in self.components)
        return False

    def canonical(self) -> str:
        """The type as a function selector spells it (`(address,uint256)[]`)."""
        if self.kind == 'array':
            assert self.inner is not None
            return f'{self.inner.canonical()}[{"" if self.length is None else self.length}]'
        if self.kind == 'tuple':
            return '(' + ','.join(c.canonical() for c in self.components) + ')'
        if self.kind in ('uint', 'int'):
            return f'{self.kind}{self.size}'
        if self.kind == 'fixed-bytes':
            return f'bytes{self.size}'
        return self.kind


def parse_type(type_name: str, components: Sequence[Mapping[str, object]] | None = None) -> AbiType:
    """`uint256`, `bytes32`, `address[2][]`, `tuple[]` (with `components`), …"""
    if not isinstance(type_name, str):
        raise ValueError('an ABI type is a string')
    array = _ARRAY.fullmatch(type_name)
    if array is not None:
        inner = parse_type(array.group(1), components)
        length = array.group(2)
        if length != '' and int(length) == 0:
            raise ValueError(f'ABI type {type_name}: a fixed array needs at least one item')
        return AbiType('array', inner=inner, length=None if length == '' else int(length))
    if type_name == 'tuple':
        if components is None:
            raise ValueError('ABI type tuple needs components')
        parsed = [_parameter(c) for c in components]
        return AbiType('tuple', components=tuple(t for t, _ in parsed), names=tuple(n for _, n in parsed))
    if type_name in ('address', 'bool', 'bytes', 'string'):
        return AbiType(type_name)  # type: ignore[arg-type]
    integer = _INT.fullmatch(type_name)
    if integer is not None:
        bits = int(integer.group(2) or '256')
        if bits % 8 != 0 or not 8 <= bits <= 256:
            raise ValueError(f'unknown ABI type {type_name}')
        return AbiType('uint' if integer.group(1) == 'u' else 'int', size=bits)
    fixed = _FIXED_BYTES.fullmatch(type_name)
    if fixed is not None and 1 <= int(fixed.group(1)) <= 32:
        return AbiType('fixed-bytes', size=int(fixed.group(1)))
    raise ValueError(f'unknown ABI type {type_name[:40]}')


def _parameter(item: Mapping[str, object]) -> tuple[AbiType, str]:
    if not isinstance(item, Mapping):
        raise ValueError('an ABI parameter is an object with a type')
    type_name = item.get('type')
    name = item.get('name', '')
    components = item.get('components')
    if not isinstance(type_name, str) or not isinstance(name, str):
        raise ValueError('an ABI parameter is an object with a type')
    if components is not None and not isinstance(components, Sequence):
        raise ValueError('ABI components are a list')
    return parse_type(type_name, components), name


def parse_parameters(items: Sequence[Mapping[str, object]]) -> list[AbiType]:
    return [_parameter(item)[0] for item in items]


# --- encoding ---


def _word(value: int) -> bytes:
    return value.to_bytes(32, 'big')


def _pad_right(data: bytes) -> bytes:
    return data + b'\x00' * (-len(data) % 32)


def _integer(value: object, what: str) -> int:
    if isinstance(value, bool):
        raise ValueError(f'{what} is a bool, not a number')
    if isinstance(value, int):
        return value
    if isinstance(value, str) and _DECIMAL.fullmatch(value) is not None:
        return int(value)
    raise ValueError(f'{what} is not a whole number (an int or a decimal string)')


def _bytes_value(value: object, what: str) -> bytes:
    if isinstance(value, bytes | bytearray):
        return bytes(value)
    return from_hex(value, what)


def _encode_value(t: AbiType, value: object, what: str) -> bytes:
    if t.kind == 'uint':
        n = _integer(value, what)
        if not 0 <= n < 1 << t.size:
            raise ValueError(f'{what} is out of range for uint{t.size}')
        return _word(n)
    if t.kind == 'int':
        n = _integer(value, what)
        if not -(1 << (t.size - 1)) <= n < 1 << (t.size - 1):
            raise ValueError(f'{what} is out of range for int{t.size}')
        return _word(n % (1 << 256))
    if t.kind == 'address':
        return b'\x00' * 12 + bytes.fromhex(parse_address(value, what)[2:])
    if t.kind == 'bool':
        if not isinstance(value, bool):
            raise ValueError(f'{what} is not a bool')
        return _word(1 if value else 0)
    if t.kind == 'fixed-bytes':
        data = _bytes_value(value, what)
        if len(data) != t.size:
            raise ValueError(f'{what} must be exactly {t.size} bytes')
        return _pad_right(data)
    if t.kind == 'bytes':
        data = _bytes_value(value, what)
        return _word(len(data)) + _pad_right(data)
    if t.kind == 'string':
        if not isinstance(value, str):
            raise ValueError(f'{what} is not a string')
        data = value.encode('utf-8')
        return _word(len(data)) + _pad_right(data)
    if t.kind == 'array':
        assert t.inner is not None
        if not isinstance(value, list | tuple):
            raise ValueError(f'{what} is not a list')
        if t.length is not None and len(value) != t.length:
            raise ValueError(f'{what} must have exactly {t.length} items')
        body = _encode_tuple([t.inner] * len(value), list(value), what)
        return body if t.length is not None else _word(len(value)) + body
    if t.kind == 'tuple':
        return _encode_tuple(list(t.components), _tuple_values(t, value, what), what)
    raise ValueError(f'{what}: unknown ABI type')


def _tuple_values(t: AbiType, value: object, what: str) -> list[object]:
    if isinstance(value, Mapping):
        if not all(t.names) or set(value.keys()) != set(t.names):
            raise ValueError(f'{what} must have exactly the fields {", ".join(t.names)}')
        return [value[name] for name in t.names]
    if isinstance(value, list | tuple) and len(value) == len(t.components):
        return list(value)
    raise ValueError(f'{what} must be a list of {len(t.components)} items or a dict by field name')


def _encode_tuple(types: Sequence[AbiType], values: Sequence[object], what: str) -> bytes:
    if len(types) != len(values):
        raise ValueError(f'{what}: expected {len(types)} values, got {len(values)}')
    encoded = [_encode_value(t, v, f'{what}[{i}]') for i, (t, v) in enumerate(zip(types, values, strict=True))]
    head_size = sum(32 if t.dynamic else len(e) for t, e in zip(types, encoded, strict=True))
    heads: list[bytes] = []
    tails: list[bytes] = []
    offset = head_size
    for t, e in zip(types, encoded, strict=True):
        if t.dynamic:
            heads.append(_word(offset))
            tails.append(e)
            offset += len(e)
        else:
            heads.append(e)
    return b''.join(heads) + b''.join(tails)


def encode(types: Sequence[AbiType], values: Sequence[object]) -> bytes:
    """`abi.encode(values…)` for these types."""
    return _encode_tuple(types, values, 'argument')


# --- functions ---


def function_selector(name: str, inputs: Sequence[AbiType]) -> bytes:
    return keccak256(f'{name}({",".join(t.canonical() for t in inputs)})'.encode())[:4]


def _split_top(text: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    current = ''
    for ch in text:
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
            if depth < 0:
                raise ValueError('unbalanced parentheses in the function signature')
        if ch == ',' and depth == 0:
            parts.append(current.strip())
            current = ''
        else:
            current += ch
    if depth != 0:
        raise ValueError('unbalanced parentheses in the function signature')
    if current.strip() != '':
        parts.append(current.strip())
    return parts


def _closing(text: str, start: int) -> int:
    """The index of the parenthesis that closes the one at `start`."""
    depth = 0
    for i in range(start, len(text)):
        depth += text[i] == '('
        depth -= text[i] == ')'
        if depth == 0:
            return i
    raise ValueError('unbalanced parentheses in the function signature')


_MODIFIERS = {'memory', 'calldata', 'storage', 'indexed', 'payable'}


def _signature_parameter(text: str) -> dict[str, object]:
    if text.startswith('tuple('):
        text = text[len('tuple') :]
    if text.startswith('('):
        end = _closing(text, 0)
        inner, rest = text[1:end], text[end + 1 :]
        tail = re.fullmatch(r'((?:\[[0-9]*\])*)\s*(.*)', rest, re.DOTALL)
        assert tail is not None
        suffix = tail.group(1)
        words = [w for w in tail.group(2).split() if w not in _MODIFIERS]
        if len(words) > 1:
            raise ValueError(f'cannot read the parameter "{text[:40]}"')
        return {
            'type': 'tuple' + suffix,
            'name': words[-1] if words else '',
            'components': [_signature_parameter(p) for p in _split_top(inner)],
        }
    words = [w for w in text.split() if w not in _MODIFIERS]
    if not words or len(words) > 2:
        raise ValueError(f'cannot read the parameter "{text[:40]}"')
    type_name = 'uint256' if words[0] == 'uint' else 'int256' if words[0] == 'int' else words[0]
    return {'type': type_name, 'name': words[1] if len(words) == 2 else ''}


def parse_signature(signature: str) -> dict[str, object]:
    """`function approve(address spender, uint256 amount)` (returns / modifiers ignored) → an ABI function item."""
    text = signature.strip()
    if text.startswith('function '):
        text = text[len('function ') :].strip()
    match = re.match(r'^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(', text)
    if match is None:
        raise ValueError('a function signature looks like "function transfer(address to, uint256 amount)"')
    start = match.end() - 1
    end = _closing(text, start)
    params = _split_top(text[start + 1 : end])
    return {'type': 'function', 'name': match.group(1), 'inputs': [_signature_parameter(p) for p in params]}


def encode_function_call(
    abi: Sequence[Mapping[str, object]] | str, function_name: str, args: Sequence[object]
) -> bytes:
    """Selector + encoded arguments. `abi`: a JSON ABI (list of items) or one human-readable function signature."""
    items: Sequence[Mapping[str, object]] = [parse_signature(abi)] if isinstance(abi, str) else abi
    if not isinstance(items, Sequence) or not _NAME.fullmatch(function_name):
        raise ValueError('pass a JSON ABI (a list) or a function signature, and a function name')
    found = [
        i for i in items if isinstance(i, Mapping) and i.get('type') == 'function' and i.get('name') == function_name
    ]
    if len(found) > 1:
        found = [i for i in found if isinstance(i.get('inputs'), Sequence) and len(i['inputs']) == len(args)]  # type: ignore[arg-type]
    if len(found) != 1:
        raise ValueError(
            f'function {function_name} is not in the ABI' if not found else f'function {function_name} is overloaded'
        )
    raw_inputs = found[0].get('inputs', [])
    if not isinstance(raw_inputs, Sequence):
        raise ValueError(f'function {function_name} has no input list')
    inputs = parse_parameters(raw_inputs)
    if not isinstance(args, list | tuple):
        raise ValueError('args is a list')
    return function_selector(function_name, inputs) + _encode_tuple(inputs, list(args), function_name)


# --- decoding (what the SDK reads back from eth_call: words, bytes and strings at the top level) ---


def decode(types: Sequence[AbiType], data: bytes) -> list[object]:
    """Top-level uint/int/address/bool/fixed bytes/bytes/string only; refuses anything out of bounds."""
    values: list[object] = []
    for i, t in enumerate(types):
        word = data[32 * i : 32 * i + 32]
        if len(word) != 32:
            raise ValueError('the answer is shorter than its types')
        n = int.from_bytes(word, 'big')
        if t.kind == 'uint':
            if n >> t.size:
                raise ValueError('a uint in the answer is out of range')
            values.append(n)
        elif t.kind == 'int':
            signed = n - (1 << 256) if n >> 255 else n
            if not -(1 << (t.size - 1)) <= signed < 1 << (t.size - 1):
                raise ValueError('an int in the answer is out of range')
            values.append(signed)
        elif t.kind == 'address':
            if n >> 160:
                raise ValueError('an address in the answer is out of range')
            values.append(checksum_address(word[12:]))
        elif t.kind == 'bool':
            if n > 1:
                raise ValueError('a bool in the answer is out of range')
            values.append(n == 1)
        elif t.kind == 'fixed-bytes':
            if any(word[t.size :]):
                raise ValueError('fixed bytes in the answer are not padded with zeros')
            values.append(word[: t.size])
        elif t.kind in ('bytes', 'string'):
            if n % 32 != 0 or n + 32 > len(data):
                raise ValueError('a dynamic value in the answer is out of bounds')
            length = int.from_bytes(data[n : n + 32], 'big')
            if n + 32 + length > len(data):
                raise ValueError('a dynamic value in the answer is out of bounds')
            raw = data[n + 32 : n + 32 + length]
            values.append(raw if t.kind == 'bytes' else raw.decode('utf-8', errors='replace'))
        else:
            raise ValueError('the SDK decodes only simple answers')
    return values

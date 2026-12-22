"""Hex, addresses and keccak256: the small pieces every other module uses.

Addresses come back EIP-55 checksummed. An address typed with mixed case must have a correct checksum (as viem
checks); all-lowercase or all-uppercase is accepted as is.
"""

from __future__ import annotations

import re

from Crypto.Hash import keccak as _keccak

_HEX = re.compile(r'^0x([0-9a-fA-F]{2})*$')
_ADDRESS = re.compile(r'^0x[0-9a-fA-F]{40}$')


def keccak256(data: bytes) -> bytes:
    hasher = _keccak.new(digest_bits=256)
    hasher.update(data)
    digest: bytes = hasher.digest()
    return digest


def to_hex(data: bytes) -> str:
    return '0x' + data.hex()


def from_hex(value: object, what: str = 'value') -> bytes:
    """Strict hex: 0x, then whole bytes. Errors name `what`, never the value (it could be a key)."""
    if not isinstance(value, str) or _HEX.fullmatch(value) is None:
        raise ValueError(f'{what} is not hex (0x and whole bytes)')
    return bytes.fromhex(value[2:])


def checksum_address(raw: bytes) -> str:
    """EIP-55 form of a 20-byte address."""
    if len(raw) != 20:
        raise ValueError('an address is 20 bytes')
    lower = raw.hex()
    digest = keccak256(lower.encode('ascii')).hex()
    return '0x' + ''.join(c.upper() if int(digest[i], 16) >= 8 else c for i, c in enumerate(lower))


def is_address(value: object) -> bool:
    if not isinstance(value, str) or _ADDRESS.fullmatch(value) is None:
        return False
    body = value[2:]
    if body == body.lower() or body == body.upper():
        return True
    return checksum_address(bytes.fromhex(body)) == value


def address(value: object, what: str = 'address') -> str:
    """The checksummed address, or ValueError naming `what`."""
    if not is_address(value):
        raise ValueError(f'{what} is not an Ethereum address')
    assert isinstance(value, str)
    return checksum_address(bytes.fromhex(value[2:]))


def address_bytes(value: str) -> bytes:
    return bytes.fromhex(address(value)[2:])


def same_address(a: str, b: str) -> bool:
    return a.lower() == b.lower()


ZERO_ADDRESS = '0x' + '00' * 20

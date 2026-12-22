"""secp256k1 for the agent key. Signing happens in OpenSSL through `cryptography` (constant-time, RFC 6979 deterministic
nonces: the same bytes viem/noble make, checked by the shared vectors), never in Python code. Python code here only
handles public data: the low-s form, the recovery id (found by recovering both candidates) and `recover_address`.
"""

from __future__ import annotations

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import Prehashed, decode_dss_signature

from .hexbytes import checksum_address, keccak256

P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)
HALF_N = N // 2

Point = tuple[int, int] | None


def _add(a: Point, b: Point) -> Point:
    if a is None:
        return b
    if b is None:
        return a
    if a[0] == b[0] and (a[1] + b[1]) % P == 0:
        return None
    doubling = a == b
    numerator = 3 * a[0] * a[0] if doubling else b[1] - a[1]
    denominator = 2 * a[1] if doubling else b[0] - a[0]
    slope = numerator * pow(denominator, -1, P) % P
    x = (slope * slope - a[0] - b[0]) % P
    return x, (slope * (a[0] - x) - a[1]) % P


def _mul(point: Point, k: int) -> Point:
    result: Point = None
    while k:
        if k & 1:
            result = _add(result, point)
        point = _add(point, point)
        k >>= 1
    return result


def address_of_point(x: int, y: int) -> str:
    return checksum_address(keccak256(x.to_bytes(32, 'big') + y.to_bytes(32, 'big'))[12:])


def recover_address(digest: bytes, signature: bytes) -> str:
    """The address that made the 65-byte `r ‖ s ‖ v` signature over `digest` (v 27/28 or 0/1)."""
    if len(digest) != 32 or len(signature) != 65:
        raise ValueError('a digest is 32 bytes and a signature 65')
    r = int.from_bytes(signature[:32], 'big')
    s = int.from_bytes(signature[32:64], 'big')
    v = signature[64]
    recid = v - 27 if v >= 27 else v
    if recid not in (0, 1) or not 0 < r < N or not 0 < s < N:
        raise ValueError('not a valid signature')
    alpha = (pow(r, 3, P) + 7) % P
    beta = pow(alpha, (P + 1) // 4, P)
    if beta * beta % P != alpha:
        raise ValueError('not a valid signature')
    y = beta if beta % 2 == recid else P - beta
    e = int.from_bytes(digest, 'big') % N
    r_inv = pow(r, -1, N)
    q = _add(_mul((r, y), s * r_inv % N), _mul(G, (-e * r_inv) % N))
    if q is None:
        raise ValueError('not a valid signature')
    return address_of_point(*q)


def load_private_key(raw: bytes) -> ec.EllipticCurvePrivateKey:
    """An OpenSSL key object for 32 key bytes in [1, n). Errors never quote the key."""
    if len(raw) != 32:
        raise ValueError('a private key is 32 bytes')
    scalar = int.from_bytes(raw, 'big')
    if not 0 < scalar < N:
        raise ValueError('not a secp256k1 private key')
    return ec.derive_private_key(scalar, ec.SECP256K1())


def key_address(key: ec.EllipticCurvePrivateKey) -> str:
    numbers = key.public_key().public_numbers()
    return address_of_point(numbers.x, numbers.y)


def sign_digest(key: ec.EllipticCurvePrivateKey, digest: bytes) -> bytes:
    """`r ‖ s ‖ v` (65 bytes, low s, v 27/28) over the 32-byte digest itself, no prefix."""
    if len(digest) != 32:
        raise ValueError('a digest is 32 bytes')
    der = key.sign(digest, ec.ECDSA(Prehashed(hashes.SHA256()), deterministic_signing=True))
    r, s = decode_dss_signature(der)
    if s > HALF_N:
        s = N - s
    body = r.to_bytes(32, 'big') + s.to_bytes(32, 'big')
    own = key_address(key)
    for v in (27, 28):
        if recover_address(digest, body + bytes([v])) == own:
            return body + bytes([v])
    raise RuntimeError('the signature does not recover to the key')

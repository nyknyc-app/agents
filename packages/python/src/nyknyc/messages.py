"""Messages signed by the agent's wallet (spec §14.4), like @nyknyc/agent's messages.ts: their hashes (EIP-191 for a
plain message, EIP-712 for typed data), the refusals before signing (typed data that looks like a token permission
unless `allow_permit`, typed data for another network: wallet-core `decodeTypedMessage`'s warnings, shared vectors) and
the short report the owner sees (one line, domain fields only).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass

from .chains import AgentChain
from .eip712 import hash_typed_data
from .hexbytes import address, from_hex, is_address, keccak256, same_address

#: Uniswap's Permit2, same address on every chain.
PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3'

_CONTROL = re.compile(r'[\u0000-\u001f\u007f-\u009f]+')
_NOT_TEXT = re.compile(r'[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]')
_TOKEN_PERMISSION_TYPE = re.compile(
    r'permit|authori[sz]ation|order|approv|allowance|transfer|withdraw|swap|delegat|maker|safe_?tx|forward|meta_?transaction',
    re.I,
)
_TOKEN_PERMISSION_FIELD = re.compile(r'^(spender|operator)$', re.I)
_IDENTIFIER = re.compile(r'^[A-Za-z_$][A-Za-z0-9_$]{0,99}$')


@dataclass(frozen=True)
class PersonalMessage:
    """`str` = text (UTF-8), `bytes` = raw bytes; signed in EIP-191 form, as `personal_sign` verifiers expect."""

    message: str | bytes


@dataclass(frozen=True)
class TypedMessage:
    typed_data: Mapping[str, object]


Message = PersonalMessage | TypedMessage


def message_hash(message: Message) -> bytes:
    """The hash a verifier passes to the wallet's `isValidSignature`."""
    if isinstance(message, TypedMessage):
        return hash_typed_data(message.typed_data)
    data = message.message.encode('utf-8') if isinstance(message.message, str) else bytes(message.message)
    return keccak256(b'\x19Ethereum Signed Message:\n' + str(len(data)).encode() + data)


def one_line(text: str, limit: int) -> str:
    """One line, at most `limit` characters: report text is shown on the owner's screen."""
    line = re.sub(r'\s+', ' ', _CONTROL.sub(' ', text)).strip()
    if line == '':
        return '(empty)'
    return line if len(line) <= limit else line[: limit - 1] + '…'


def _as_text(data: bytes) -> str | None:
    try:
        text = data.decode('utf-8')
    except UnicodeDecodeError:
        return None
    return None if '\ufffd' in text or _NOT_TEXT.search(text) else text


def message_report(chain: AgentChain, message: str | bytes) -> dict[str, object]:
    text = message if isinstance(message, str) else _as_text(bytes(message))
    summary = f'Signed a message: {one_line(text, 200)}' if text is not None else f'Signed {len(message)} bytes of data'
    return {'kind': 'message', 'chainId': chain.chain_id, 'summary': summary}


def _domain(typed_data: Mapping[str, object]) -> Mapping[str, object]:
    domain = typed_data.get('domain')
    return domain if isinstance(domain, Mapping) else {}


def _chain_id(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and re.fullmatch(r'[0-9]{1,20}', value):
        return int(value)
    return None


def typed_data_warnings(typed_data: Mapping[str, object], chain: AgentChain) -> list[str]:
    """'token-permission' and 'other-chain', as wallet-core's decoder gives them (shared vectors)."""
    domain = _domain(typed_data)
    warnings: list[str] = []
    verifying = domain.get('verifyingContract')
    is_token = is_address(verifying) and any(
        same_address(str(verifying), token) for token in [PERMIT2, *(c.address for c in chain.stablecoins)]
    )
    primary = typed_data.get('primaryType')
    types = typed_data.get('types')
    named = [
        (name, fields)
        for name, fields in (types.items() if isinstance(types, Mapping) else [])
        if name != 'EIP712Domain'
    ]
    looks_like = (isinstance(primary, str) and _TOKEN_PERMISSION_TYPE.search(primary) is not None) or any(
        _TOKEN_PERMISSION_TYPE.search(str(name)) is not None
        or any(
            isinstance(f, Mapping) and _TOKEN_PERMISSION_FIELD.fullmatch(str(f.get('name', ''))) is not None
            for f in (fields if isinstance(fields, list | tuple) else [])
        )
        for name, fields in named
    )
    if is_token or looks_like:
        warnings.append('token-permission')
    if 'chainId' in domain and domain['chainId'] is not None and _chain_id(domain['chainId']) != chain.chain_id:
        warnings.append('other-chain')
    return warnings


def assert_message_allowed(message: str | bytes, allow_permit: bool) -> None:
    """Raises for exactly 32 raw bytes unless `allow_permit` (AG9 S6, = @nyknyc/agent's `assertMessageAllowed`): a
    digest signed as a personal message is how some protocols take orders that hand over tokens."""
    if isinstance(message, bytes) and len(message) == 32 and not allow_permit:
        raise ValueError(
            'refused: this message is 32 raw bytes, which is how some protocols sign orders that hand over tokens; '
            'pass allow_permit=True only if the agent really means to sign it'
        )


def assert_typed_data_allowed(typed_data: Mapping[str, object], chain: AgentChain, allow_permit: bool) -> None:
    warnings = typed_data_warnings(typed_data, chain)
    if 'other-chain' in warnings:
        raise ValueError(
            f'refused: this typed data is for network {_domain(typed_data).get("chainId")}, not {chain.chain_id}'
        )
    if 'token-permission' in warnings and not allow_permit:
        raise ValueError(
            'refused: this typed data looks like a token permission (a permit lets someone else move the '
            "wallet's tokens); pass allow_permit=True only if the agent really means to give it"
        )


def _reported_domain(domain: Mapping[str, object]) -> dict[str, object]:
    reported: dict[str, object] = {}
    for key, limit in (('name', 100), ('version', 40)):
        value = domain.get(key)
        if isinstance(value, str) and value.strip() != '':
            reported[key] = one_line(value, limit)
    chain_id = _chain_id(domain.get('chainId'))
    if chain_id is not None and 0 < chain_id <= 2**53 - 1:
        reported['chainId'] = chain_id
    verifying = domain.get('verifyingContract')
    if is_address(verifying):
        reported['verifyingContract'] = address(verifying)
    salt = domain.get('salt')
    if isinstance(salt, str):
        try:
            if len(from_hex(salt)) == 32:
                reported['salt'] = salt
        except ValueError:
            pass
    return reported


def typed_data_report(chain: AgentChain, typed_data: Mapping[str, object]) -> dict[str, object] | None:
    """The report for `/api/agent/messages`, or None when the API would refuse it (no domain field, odd type name)."""
    domain = _reported_domain(_domain(typed_data))
    primary = typed_data.get('primaryType')
    if not domain or not isinstance(primary, str) or _IDENTIFIER.fullmatch(primary) is None:
        return None
    where = domain.get('name', domain.get('verifyingContract', 'an app'))
    return {
        'kind': 'typed-data',
        'chainId': chain.chain_id,
        'domain': domain,
        'primaryType': primary,
        'summary': f'Signed {primary} for {one_line(str(where), 100)}',
    }

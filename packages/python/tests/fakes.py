"""Test doubles: NYKNYC's agent API in memory (a `Fetch`), and a chain answering the few JSON-RPC calls the SDK makes
(like wallet-core's fake chain). The owner is the passkey wallet of contracts/test/fixtures/wallet-vectors.json (its
address and salt were checked against the real KernelFactory by the fork tests).
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from nyknyc import abi
from nyknyc.hexbytes import address, from_hex, to_hex
from nyknyc.kernel import (
    ENTRY_POINT,
    WEIGHTED_VALIDATOR,
    Call,
    EcdsaGuardian,
    Guardian,
    PasskeyGuardian,
    create_agent_wallet,
    encode_execute,
    guardian_key,
    uuid_to_int,
)
from nyknyc.rpc import USER_OPERATION_EVENT, Chain
from nyknyc.secp256k1 import recover_address
from nyknyc.signer import signer_registration_hash
from nyknyc.user_op import UserOp, apply_gas_quote, user_op_hash

SEPOLIA = 11_155_111
API_KEY = 'nyk_test_' + 'A' * 43
AGENT_ID = '7a9e0c1d-2b3c-4d5e-9f01-23456789abcd'
RECIPIENT = '0x00000000000000000000000000000000000000AA'

_W: Any = json.loads((Path(__file__).parents[3] / 'contracts/test/fixtures/wallet-vectors.json').read_text())
_P = _W['passkeys']


def _passkey(raw: Any) -> PasskeyGuardian:
    return PasskeyGuardian(int(raw['x'], 16), int(raw['y'], 16), from_hex(raw['authenticatorIdHash']))


PHONE = _passkey(_P[0])
LAPTOP = _passkey(_P[1])
OWNER_WALLET: str = _W['wallet']['address']
OWNER_SALT: str = _W['wallet']['salt']

QUOTE_FIELDS = {
    'callGasLimit': '0x30d40',
    'verificationGasLimit': '0x30d40',
    'preVerificationGas': '0xc350',
    'maxFeePerGas': '0x3b9aca00',
    'maxPriorityFeePerGas': '0x3b9aca00',
    'paymaster': '0x777777777777AeC03fd955926DbF81597e66834C',
    'paymasterData': '0x1234',
    'paymasterVerificationGasLimit': '0x186a0',
    'paymasterPostOpGasLimit': '0xc350',
}


def key_json(guardian: Guardian) -> dict[str, str]:
    if isinstance(guardian, EcdsaGuardian):
        return {'type': 'ecdsa', 'address': guardian.address}
    return {
        'type': 'passkey',
        'x': '0x' + guardian.x.to_bytes(32, 'big').hex(),
        'y': '0x' + guardian.y.to_bytes(32, 'big').hex(),
        'authenticatorIdHash': to_hex(guardian.authenticator_id_hash),
        'key': to_hex(guardian_key(guardian)),
    }


@dataclass
class FakeApi:
    """`lie`: 'extra-owner-key' | 'other-hash' | 'other-owner' | 'quote-extra-field' | 'not-landed' (AG9 S11b: the
    transaction it names doesn't carry the op) | 'hides-revert' (it says success, the chain says reverted) makes it
    dishonest in one way. `receipts` is the chain's (fake_chain reads it): each send lands in its own transaction."""

    lie: str | None = None
    owner_keys: list[Guardian] = field(default_factory=lambda: [PHONE])
    status: str = 'active'
    signer: str | None = None
    quotes: list[UserOp] = field(default_factory=list)
    sent: list[dict[str, str]] = field(default_factory=list)
    reports: list[object] = field(default_factory=list)
    calls: list[str] = field(default_factory=list)
    headers: list[Mapping[str, str]] = field(default_factory=list)
    bodies: list[bytes] = field(default_factory=list)
    receipts: dict[str, list[dict[str, object]]] = field(default_factory=dict)

    def _view(self) -> dict[str, object]:
        assert self.signer is not None
        keys = list(self.owner_keys)
        if self.lie == 'extra-owner-key':
            keys.append(EcdsaGuardian('0x1111111111111111111111111111111111111111'))
        wallet = create_agent_wallet(uuid_to_int(AGENT_ID), self.signer, keys)
        return {
            'agent': self._agent(),
            'signer': self.signer,
            'address': wallet.address,
            'salt': to_hex(wallet.salt),
            'factory': wallet.factory,
            'factoryData': to_hex(wallet.factory_data),
            'ownerWallet': '0x000000000000000000000000000000000000dEaD' if self.lie == 'other-owner' else OWNER_WALLET,
            'ownerSalt': OWNER_SALT,
            'ownerKeys': [key_json(k) for k in keys],
            'ownerKeysFrom': None,
            'deployedOn': [],
        }

    def _agent(self) -> dict[str, str]:
        return {'id': AGENT_ID, 'name': 'Payout bot', 'status': self.status, 'dailyLimitMicros': '1000000'}

    def fetch(self, method: str, url: str, headers: Mapping[str, str], body: bytes | None) -> tuple[int, bytes]:
        path = url.split('://', 1)[1].split('/', 1)[1].split('?', maxsplit=1)[0]
        self.calls.append(f'{method} /{path}')
        self.headers.append(dict(headers))
        self.bodies.append(body or b'')
        data: Any = json.loads(body) if body else None

        def answer(status: int, value: object) -> tuple[int, bytes]:
            return status, json.dumps(value).encode()

        if headers.get('authorization') != f'Bearer {API_KEY}':
            return answer(401, {'error': 'bad_api_key'})
        if path == 'api/agent/me':
            return answer(200, {'agent': self._agent(), 'registered': self.signer is not None})
        if path == 'api/agent/register':
            signer = address(data['signer'])
            digest = signer_registration_hash('agent signer', AGENT_ID, signer)
            if recover_address(digest, from_hex(data['proof'])) != signer:
                return answer(400, {'error': 'bad_proof'})
            self.signer = signer
            return answer(200, self._view())
        if self.signer is None:
            return answer(404, {'error': 'not_registered'})
        if path == 'api/agent/wallet':
            return answer(200, self._view())
        if path == 'api/agent/quote':
            if self.status == 'paused':
                return answer(403, {'error': 'agent_paused'})
            raw = data['userOp']
            op = apply_gas_quote(
                UserOp(
                    sender=address(raw['sender']),
                    nonce=int(raw['nonce'], 16),
                    call_data=from_hex(raw['callData']),
                    factory=raw.get('factory'),
                    factory_data=from_hex(raw['factoryData']) if 'factoryData' in raw else None,
                ),
                QUOTE_FIELDS,
            )
            self.quotes.append(op)
            hashed = op
            if self.lie == 'other-hash':
                hashed = UserOp(**{**op.__dict__, 'call_data': encode_execute([Call(RECIPIENT, 123, b'')])})
            quote: dict[str, str] = dict(QUOTE_FIELDS)
            if self.lie == 'quote-extra-field':
                quote['sender'] = RECIPIENT
            return answer(
                200,
                {
                    'quote': quote,
                    'userOpHash': to_hex(user_op_hash(hashed, data['chainId'])),
                    'payer': 'user',
                    'maxMicros': '420000',
                    'feeMicros': None,
                    'validUntil': '2026-12-22T00:10:00.000Z',
                },
            )
        if path == 'api/agent/send':
            self.sent.append(data['userOp'])
            if not self.quotes:
                return answer(400, {'error': 'no_quote'})
            landed = to_hex(user_op_hash(self.quotes[-1], data['chainId']))
            self.receipts['0x' + 'cd' * 32] = (
                []
                if self.lie == 'not-landed'
                else [user_operation_event_log(landed, self.quotes[-1].sender, success=self.lie != 'hides-revert')]
            )
            return answer(200, {'userOpHash': landed})
        if path.startswith('api/agent/ops/'):
            return answer(200, {'status': 'included', 'success': True, 'transactionHash': '0x' + 'cd' * 32})
        if path == 'api/agent/messages':
            self.reports.append(data)
            return answer(200, {'ok': True})
        if path == 'api/agent/activity':
            return answer(200, {'items': [], 'messages': []})
        return answer(404, {'error': 'not_found'})


@dataclass
class FakeWallet:
    address: str
    guardians: Sequence[Guardian]
    threshold: int = 100


def _selector(signature: str) -> bytes:
    item = abi.parse_signature(signature)
    inputs = item['inputs']
    assert isinstance(inputs, list)
    return abi.function_selector(str(item['name']), abi.parse_parameters(inputs))


_WEIGHTED_STORAGE = _selector('function weightedStorage(address)')
_GUARDIAN = _selector('function guardian(uint256,address)')
_GET_NONCE = _selector('function getNonce(address,uint192)')
_BALANCE_OF = _selector('function balanceOf(address)')


def user_operation_event_log(user_op_hash: str, sender: str, success: bool) -> dict[str, object]:
    """The EntryPoint's `UserOperationEvent` for one op, as a receipt log (= wallet-core's test-support)."""
    return {
        'address': ENTRY_POINT,
        'topics': [
            to_hex(USER_OPERATION_EVENT),
            user_op_hash,
            '0x' + bytes(12).hex() + sender[2:].lower(),
            '0x' + bytes(12).hex() + QUOTE_FIELDS['paymaster'][2:].lower(),
        ],
        'data': to_hex(b''.join(v.to_bytes(32, 'big') for v in (0, int(success), 10**9, 100_000))),
    }


def fake_chain(
    wallets: Sequence[FakeWallet] = (),
    name: str = 'sepolia',
    receipts: Mapping[str, list[dict[str, object]]] | None = None,
) -> Chain:
    """Deployed `wallets` (code + their lists), nonce 0, no balances; `receipts` by transaction hash (logs only)."""
    by_address = {w.address.lower(): w for w in wallets}

    def word(*values: int) -> str:
        return to_hex(b''.join(v.to_bytes(32, 'big') for v in values))

    def transport(method: str, params: list[object]) -> object:
        if method == 'eth_blockNumber':
            return '0x10'
        if method == 'eth_getCode':
            return '0x60' if str(params[0]).lower() in by_address else '0x'
        if method == 'eth_getBalance':
            return '0x0'
        if method == 'eth_getTransactionReceipt':
            logs = (receipts or {}).get(str(params[0]).lower())
            return None if logs is None else {'transactionHash': params[0], 'status': '0x1', 'logs': logs}
        if method == 'eth_call':
            call: Any = params[0]
            data = from_hex(call['data'])
            selector, args = data[:4], data[4:]
            if selector in (_GET_NONCE, _BALANCE_OF):
                return word(0)
            if str(call['to']).lower() == WEIGHTED_VALIDATOR.lower():
                if selector == _WEIGHTED_STORAGE:
                    wallet = by_address['0x' + args[12:32].hex()]
                    return word(100 * len(wallet.guardians), wallet.threshold, len(wallet.guardians))
                if selector == _GUARDIAN:
                    index = int.from_bytes(args[:32], 'big')
                    wallet = by_address['0x' + args[44:64].hex()]
                    g = wallet.guardians[index]
                    type_byte = b'\x02' if isinstance(g, PasskeyGuardian) else b'\x01'
                    return to_hex(
                        abi.encode(
                            [abi.parse_type('bytes1'), abi.parse_type('uint24'), abi.parse_type('bytes')],
                            [type_byte, 100, guardian_key(g)],
                        )
                    )
        raise ConnectionError(f'the fake chain has no answer for {method}')

    return Chain(name, transport)

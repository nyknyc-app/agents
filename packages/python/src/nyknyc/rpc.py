"""Chain reads over JSON-RPC (stdlib `urllib`, no client library): what the SDK needs to build and check an op. Every
read that a decision rests on happens at one block (wallet-core V13 finding 1): `read_wallet_on_chain` returns the
block, and the nonce is read at it. Errors name the network, never the RPC URL (it may hold a provider key).
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from . import abi
from .hexbytes import from_hex, keccak256, to_hex
from .kernel import (
    ENTRY_POINT,
    WEIGHTED_VALIDATOR,
    Guardian,
    WalletDeployment,
    assert_safe_guardian_set,
    guardian_from_key,
)

#: (method, params) → the JSON-RPC result, or raises
Transport = Callable[[str, list[object]], object]

_QUANTITY = re.compile(r'^0x[0-9a-fA-F]{1,64}$')
_WORD = re.compile(r'^0x[0-9a-fA-F]{64}$')
#: topic 0 of the EntryPoint v0.7's `UserOperationEvent` (= wallet-core `findUserOpOutcome`'s)
USER_OPERATION_EVENT = keccak256(b'UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)')
_T = abi.parse_type


def http_transport(url: str, network: str, timeout: float = 30.0) -> Transport:
    """A JSON-RPC client over HTTP(S) for one network. AG9 S11: https only, plain http only to this machine (the RPC
    answers what the SDK signs over); the error never quotes the URL (it may hold a provider key)."""
    parsed = urllib.parse.urlsplit(url)
    local = parsed.hostname in ('127.0.0.1', 'localhost', '::1')
    if not (parsed.scheme == 'https' or (parsed.scheme == 'http' and local)) or parsed.hostname is None:
        raise ValueError(f'the RPC URL for {network} must be https (http only for localhost)')
    counter = 0

    def call(method: str, params: list[object]) -> object:
        nonlocal counter
        counter += 1
        body = json.dumps({'jsonrpc': '2.0', 'id': counter, 'method': method, 'params': params}).encode()
        request = urllib.request.Request(  # noqa: S310 (the developer's own RPC URL, http(s) checked in config)
            url, data=body, headers={'content-type': 'application/json'}, method='POST'
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
                answer = json.loads(response.read())
        except Exception as error:
            raise ConnectionError(f"couldn't read {network} ({method}); try again") from error
        if not isinstance(answer, dict) or 'result' not in answer:
            raise ConnectionError(f'{network} refused {method}')
        return answer['result']

    return call


@dataclass(frozen=True)
class Chain:
    """One network's reads."""

    name: str
    transport: Transport

    def _quantity(self, value: object, what: str) -> int:
        if not isinstance(value, str) or _QUANTITY.fullmatch(value) is None:
            raise ConnectionError(f'{self.name} answered {what} with something that is not a number')
        return int(value, 16)

    def block_number(self) -> int:
        return self._quantity(self.transport('eth_blockNumber', []), 'eth_blockNumber')

    def code(self, address: str, block: int) -> bytes:
        return from_hex(self.transport('eth_getCode', [address, hex(block)]), f'{self.name} eth_getCode answer')

    def balance(self, address: str, block: int) -> int:
        return self._quantity(self.transport('eth_getBalance', [address, hex(block)]), 'eth_getBalance')

    def receipt_logs(self, transaction_hash: str) -> list[dict[str, object]] | None:
        """The transaction's receipt logs, or None while this RPC doesn't have it."""
        receipt = self.transport('eth_getTransactionReceipt', [transaction_hash])
        if receipt is None:
            return None
        logs = receipt.get('logs') if isinstance(receipt, dict) else None
        if not isinstance(logs, list) or not all(isinstance(log, dict) for log in logs):
            raise ConnectionError(
                f'{self.name} answered eth_getTransactionReceipt with something that is not a receipt'
            )
        return logs

    def call(self, to: str, data: bytes, block: int | str = 'latest') -> bytes:
        at = hex(block) if isinstance(block, int) else block
        answer = self.transport('eth_call', [{'to': to, 'data': to_hex(data)}, at])
        return from_hex(answer, f'{self.name} eth_call answer')

    def call_decoded(
        self, to: str, signature: str, args: Sequence[object], returns: Sequence[str], block: int | str
    ) -> list[object]:
        item = abi.parse_signature(signature)
        data = abi.encode_function_call([item], str(item['name']), list(args))
        return abi.decode([_T(t) for t in returns], self.call(to, data, block))


def user_op_success(logs: Sequence[dict[str, object]], user_op_hash: str) -> bool | None:
    """AG9 S11b, = wallet-core `findUserOpOutcome`: the `success` of the EntryPoint's own `UserOperationEvent` for
    exactly this userOp hash in a receipt's logs; None when the receipt doesn't carry it (a bundle carries other
    ops)."""
    found: list[bool] = []
    for log in logs:
        topics = log.get('topics')
        if not (
            isinstance(log.get('address'), str)
            and str(log['address']).lower() == ENTRY_POINT.lower()
            and isinstance(topics, list)
            and len(topics) == 4
            and all(isinstance(t, str) and _WORD.fullmatch(t) for t in topics)
            and from_hex(topics[0]) == USER_OPERATION_EVENT
            and str(topics[1]).lower() == user_op_hash.lower()
        ):
            continue
        data = from_hex(log.get('data'), 'UserOperationEvent data')
        if len(data) != 128 or int.from_bytes(data[32:64], 'big') > 1:
            raise ConnectionError('the EntryPoint event for this op is malformed')
        found.append(data[63] == 1)
    if len(found) > 1:
        raise ConnectionError('the op appears twice in one receipt')
    return found[0] if found else None


def is_deployed(chain: Chain, address: str, block: int) -> bool:
    return len(chain.code(address, block)) > 0


def read_deployed_guardians(chain: Chain, account: str, block: int) -> list[Guardian]:
    """The list of a deployed wallet, in on-chain order (= signature index); raises on a set breaking A3/E2."""
    _, threshold, length = chain.call_decoded(
        WEIGHTED_VALIDATOR,
        'function weightedStorage(address account)',
        [account],
        ['uint24', 'uint24', 'uint32'],
        block,
    )
    assert isinstance(threshold, int) and isinstance(length, int)
    if length > 64:
        raise ValueError(f'the wallet lists {length} keys on {chain.name}: not a NYKNYC wallet')
    entries: list[tuple[Guardian, int]] = []
    for i in range(length):
        type_byte, weight, key = chain.call_decoded(
            WEIGHTED_VALIDATOR,
            'function guardian(uint256 index, address account)',
            [i, account],
            ['bytes1', 'uint24', 'bytes'],
            block,
        )
        assert isinstance(type_byte, bytes) and isinstance(weight, int) and isinstance(key, bytes)
        entries.append((guardian_from_key(type_byte, key), weight))
    assert_safe_guardian_set(threshold, entries)
    return [g for g, _ in entries]


@dataclass(frozen=True)
class WalletOnChain:
    deployed: bool
    guardians: list[Guardian]
    block: int


def read_wallet_on_chain(chain: Chain, deployment: WalletDeployment) -> WalletOnChain:
    """`deployed` and the list at one block; where the wallet isn't deployed, its original list (A1)."""
    block = chain.block_number()
    deployed = is_deployed(chain, deployment.address, block)
    guardians = (
        read_deployed_guardians(chain, deployment.address, block) if deployed else list(deployment.initial_guardians)
    )
    return WalletOnChain(deployed, guardians, block)


def read_nonce(chain: Chain, wallet: str, block: int) -> int:
    """The root key's nonce (key 0), at the block the list was read at."""
    (nonce,) = chain.call_decoded(
        ENTRY_POINT, 'function getNonce(address sender, uint192 key)', [wallet, 0], ['uint256'], block
    )
    assert isinstance(nonce, int)
    return nonce

"""One ERC-4337 v0.7 userOp (spec §2, T1): built here from the calls, with only gas and paymaster fields taken from the
API's quote (`apply_gas_quote`), and its hash computed here (`user_op_hash`, EntryPoint v0.7's `getUserOpHash`).
"""

from __future__ import annotations

import dataclasses
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from . import abi
from .hexbytes import address, from_hex, keccak256, same_address, to_hex
from .kernel import ENTRY_POINT, Call, WalletDeployment, encode_execute

_QUANTITY = re.compile(r'^0x[0-9a-fA-F]{1,64}$')
_T = abi.parse_type


@dataclass(frozen=True)
class UserOp:
    sender: str
    nonce: int
    call_data: bytes
    factory: str | None = None
    factory_data: bytes | None = None
    call_gas_limit: int = 0
    verification_gas_limit: int = 0
    pre_verification_gas: int = 0
    max_fee_per_gas: int = 0
    max_priority_fee_per_gas: int = 0
    paymaster: str | None = None
    paymaster_data: bytes | None = None
    paymaster_verification_gas_limit: int | None = None
    paymaster_post_op_gas_limit: int | None = None
    signature: bytes = b''


def build_user_op(deployment: WalletDeployment, deployed: bool, nonce: int, calls: Sequence[Call]) -> UserOp:
    """The op's own fields: sender, nonce, callData and, where the wallet isn't on this network yet, its factory."""
    return UserOp(
        sender=deployment.address,
        nonce=nonce,
        call_data=encode_execute(calls),
        factory=None if deployed else deployment.factory,
        factory_data=None if deployed else deployment.factory_data,
    )


_GAS_FIELDS = {
    'callGasLimit': 'call_gas_limit',
    'verificationGasLimit': 'verification_gas_limit',
    'preVerificationGas': 'pre_verification_gas',
    'maxFeePerGas': 'max_fee_per_gas',
    'maxPriorityFeePerGas': 'max_priority_fee_per_gas',
    'paymasterVerificationGasLimit': 'paymaster_verification_gas_limit',
    'paymasterPostOpGasLimit': 'paymaster_post_op_gas_limit',
}


def _quantity(value: object, what: str) -> int:
    if isinstance(value, str) and _QUANTITY.fullmatch(value) is not None:
        return int(value, 16)
    raise ValueError(f"the quote's {what} is not a hex quantity")


def apply_gas_quote(op: UserOp, quote: object) -> UserOp:
    """Copies only gas + paymaster fields from an untrusted quote (exactly these keys, a paymaster required)."""
    if not isinstance(quote, Mapping) or set(quote.keys()) != {*_GAS_FIELDS, 'paymaster', 'paymasterData'}:
        raise ValueError("the NYKNYC API's quote has other fields than gas and paymaster: not using it")
    fields: dict[str, object] = {field: _quantity(quote[key], key) for key, field in _GAS_FIELDS.items()}
    paymaster = address(quote['paymaster'], "the quote's paymaster")
    # AG9 S1: EntryPoint v0.7 reads a zero paymaster as none and takes the gas from the wallet's own ETH, priced by
    # the API. Any other paymaster pays from its own deposit (or the op fails validation).
    if same_address(paymaster, '0x' + '00' * 20):
        raise ValueError('the quote has no paymaster: the wallet would pay the gas itself')
    if same_address(paymaster, op.sender):
        raise ValueError('the wallet cannot be its own paymaster')
    fields['paymaster'] = paymaster
    fields['paymaster_data'] = from_hex(quote['paymasterData'], "the quote's paymasterData")
    return dataclasses.replace(op, **fields)  # type: ignore[arg-type]


def _u128_pair(high: int, low: int) -> bytes:
    return high.to_bytes(16, 'big') + low.to_bytes(16, 'big')


def user_op_hash(op: UserOp, chain_id: int) -> bytes:
    """EntryPoint v0.7 `getUserOpHash` (the signature is not part of it)."""
    init_code = b'' if op.factory is None else bytes.fromhex(op.factory[2:]) + (op.factory_data or b'')
    paymaster_and_data = b''
    if op.paymaster is not None:
        paymaster_and_data = (
            bytes.fromhex(op.paymaster[2:])
            + _u128_pair(op.paymaster_verification_gas_limit or 0, op.paymaster_post_op_gas_limit or 0)
            + (op.paymaster_data or b'')
        )
    packed = abi.encode(
        [
            _T('address'),
            _T('uint256'),
            _T('bytes32'),
            _T('bytes32'),
            _T('bytes32'),
            _T('uint256'),
            _T('bytes32'),
            _T('bytes32'),
        ],
        [
            op.sender,
            op.nonce,
            keccak256(init_code),
            keccak256(op.call_data),
            _u128_pair(op.verification_gas_limit, op.call_gas_limit),
            op.pre_verification_gas,
            _u128_pair(op.max_priority_fee_per_gas, op.max_fee_per_gas),
            keccak256(paymaster_and_data),
        ],
    )
    return keccak256(
        abi.encode([_T('bytes32'), _T('address'), _T('uint256')], [keccak256(packed), ENTRY_POINT, chain_id])
    )


def user_op_to_json(op: UserOp) -> dict[str, str]:
    """The RPC form (quantities as 0x-hex) that `/api/agent/send` takes, like wallet-core's `userOpToJson`."""
    json = {
        'sender': op.sender,
        'nonce': hex(op.nonce),
        'callData': to_hex(op.call_data),
        'callGasLimit': hex(op.call_gas_limit),
        'verificationGasLimit': hex(op.verification_gas_limit),
        'preVerificationGas': hex(op.pre_verification_gas),
        'maxFeePerGas': hex(op.max_fee_per_gas),
        'maxPriorityFeePerGas': hex(op.max_priority_fee_per_gas),
        'signature': to_hex(op.signature),
    }
    if op.factory is not None:
        json['factory'] = op.factory
    if op.factory_data is not None:
        json['factoryData'] = to_hex(op.factory_data)
    if op.paymaster is not None:
        json['paymaster'] = op.paymaster
    if op.paymaster_data is not None:
        json['paymasterData'] = to_hex(op.paymaster_data)
    if op.paymaster_verification_gas_limit is not None:
        json['paymasterVerificationGasLimit'] = hex(op.paymaster_verification_gas_limit)
    if op.paymaster_post_op_gas_limit is not None:
        json['paymasterPostOpGasLimit'] = hex(op.paymaster_post_op_gas_limit)
    return json

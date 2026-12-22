"""The NYKNYC wallet's bytes (spec §1, §14.1): Kernel 3.3 with WeightedValidator as root, its guardian entries, the
validator data with invariants A3 and E2, the agent wallet's salt / init data / address, Kernel `execute`, and the
signature wrappers (validator list, Kernel's wrapped 1271 hash, 1271, 6492). The same bytes as wallet-core (shared
vectors). Every list goes through `validator_data`; nothing else encodes one.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from . import abi
from .eip712 import hash_typed_data
from .hexbytes import ZERO_ADDRESS, address, checksum_address, keccak256, same_address, to_hex

# Same address on every chain (wallet-core addresses.ts, checked by the fork tests).
ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'
KERNEL_FACTORY = '0x2577507b78c2008Ff367261CB6285d44ba5eF2E9'
FACTORY_STAKER = '0xd703aaE79538628d27099B8c4f621bE4CCd142d5'
KERNEL_PROXY_INIT_CODE_HASH = bytes.fromhex('c452397f1e7518f8cea0566ac057e243bb1643f6298aba8eec8cdee78ee3b3dd')
WEIGHTED_VALIDATOR = '0x144F02c15a8CB2E01D35bf2af8e9eFD96401e44b'
WEIGHTED_ECDSA_VALIDATOR = '0xeD89244160CfE273800B58b1B534031699dFeEEE'
RECOVERY_ACTION = '0xe884C2868CC82c16177eC73a93f7D9E6F3A5DC6E'

# Product constants (wallet-core invariants.ts): A3 and E2.
GUARDIAN_THRESHOLD = 100
GUARDIAN_WEIGHT = 100
MAX_GUARDIANS = 10
AGENT_SALT_DOMAIN = 'nyknyc.v2.agent'

ERC6492_MAGIC = bytes.fromhex('64926492' * 8)
_UUID = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')

_T = abi.parse_type


@dataclass(frozen=True)
class PasskeyGuardian:
    x: int
    y: int
    #: keccak256 of the WebAuthn credential id
    authenticator_id_hash: bytes
    type: str = 'passkey'


@dataclass(frozen=True)
class EcdsaGuardian:
    address: str
    type: str = 'ecdsa'


Guardian = PasskeyGuardian | EcdsaGuardian


def ecdsa_guardian(value: str) -> EcdsaGuardian:
    """An Ethereum key as a signer; never the zero address (E2)."""
    checked = address(value, 'a signer')
    if same_address(checked, ZERO_ADDRESS):
        raise ValueError('the zero address is never a signer (E2)')
    return EcdsaGuardian(checked)


def guardian_key(guardian: Guardian) -> bytes:
    if isinstance(guardian, PasskeyGuardian):
        return guardian.x.to_bytes(32, 'big') + guardian.y.to_bytes(32, 'big') + guardian.authenticator_id_hash
    return bytes.fromhex(guardian.address[2:])


def guardian_from_key(type_byte: bytes, key: bytes) -> Guardian:
    """A guardian as WeightedValidator stores it (`guardian(i, account)`); anything else raises."""
    if type_byte == b'\x02' and len(key) == 96:
        return PasskeyGuardian(int.from_bytes(key[:32], 'big'), int.from_bytes(key[32:64], 'big'), key[64:])
    if type_byte == b'\x01' and len(key) == 20:
        return EcdsaGuardian(checksum_address(key))
    raise ValueError(f'unknown guardian: type 0x{type_byte.hex()}, {len(key)}-byte key')


def same_guardian(a: Guardian, b: Guardian) -> bool:
    return type(a) is type(b) and guardian_key(a) == guardian_key(b)


def guardian_index(guardians: Sequence[Guardian], guardian: Guardian) -> int:
    for i, g in enumerate(guardians):
        if same_guardian(g, guardian):
            return i
    raise ValueError('this key is not a signer of the wallet')


def assert_safe_guardian_set(threshold: int, entries: Sequence[tuple[Guardian, int]]) -> None:
    """A3 + E2 (wallet-core validator-data.ts): threshold and weights 100, 1 to 10 keys, no zero address, none twice."""
    if threshold != GUARDIAN_THRESHOLD:
        raise ValueError(f'unsafe guardian set (A3, threshold): threshold {threshold}, must be {GUARDIAN_THRESHOLD}')
    if not entries:
        raise ValueError('unsafe guardian set (A3, no-guardians): the list is empty')
    if len(entries) > MAX_GUARDIANS:
        raise ValueError(f'unsafe guardian set (E2, too-many-guardians): {len(entries)} keys, at most {MAX_GUARDIANS}')
    for i, (guardian, weight) in enumerate(entries):
        if weight != GUARDIAN_WEIGHT:
            raise ValueError(f'unsafe guardian set (A3, weight): guardian {i} has weight {weight}')
        if isinstance(guardian, EcdsaGuardian) and same_address(guardian.address, ZERO_ADDRESS):
            raise ValueError(f'unsafe guardian set (E2, zero-address): guardian {i} is the zero address')
        if any(same_guardian(earlier, guardian) for earlier, _ in entries[:i]):
            raise ValueError(f'unsafe guardian set (E2, duplicate-guardian): guardian {i} is listed twice')


def encode_guardian(guardian: Guardian, weight: int = GUARDIAN_WEIGHT) -> bytes:
    type_byte = b'\x02' if isinstance(guardian, PasskeyGuardian) else b'\x01'
    return type_byte + weight.to_bytes(3, 'big') + guardian_key(guardian)


def validator_data(guardians: Sequence[Guardian]) -> bytes:
    """threshold (3 B) ‖ delay (6 B, 0) ‖ abi.encode(bytes[] entries), only for a list passing A3/E2."""
    assert_safe_guardian_set(GUARDIAN_THRESHOLD, [(g, GUARDIAN_WEIGHT) for g in guardians])
    entries = [encode_guardian(g) for g in guardians]
    return GUARDIAN_THRESHOLD.to_bytes(3, 'big') + bytes(6) + abi.encode([_T('bytes[]')], [entries])


_INITIALIZE = abi.function_selector(
    'initialize', [_T('bytes21'), _T('address'), _T('bytes'), _T('bytes'), _T('bytes[]')]
)
_DEPLOY_WITH_FACTORY = abi.function_selector('deployWithFactory', [_T('address'), _T('bytes'), _T('bytes32')])
_EXECUTE = abi.function_selector('execute', [_T('bytes32'), _T('bytes')])
ROOT_VALIDATION_ID = b'\x01' + bytes.fromhex(WEIGHTED_VALIDATOR[2:])


def kernel_initialize_call(guardians: Sequence[Guardian]) -> bytes:
    """Kernel `initialize`: root = WeightedValidator, no hook, no hook data, no init config (spec §1.1)."""
    return _INITIALIZE + abi.encode(
        [_T('bytes21'), _T('address'), _T('bytes'), _T('bytes'), _T('bytes[]')],
        [ROOT_VALIDATION_ID, ZERO_ADDRESS, validator_data(guardians), b'', []],
    )


def factory_data(guardians: Sequence[Guardian], salt: bytes) -> bytes:
    return _DEPLOY_WITH_FACTORY + abi.encode(
        [_T('address'), _T('bytes'), _T('bytes32')], [KERNEL_FACTORY, kernel_initialize_call(guardians), salt]
    )


def wallet_address(guardians: Sequence[Guardian], salt: bytes) -> str:
    """CREATE2 address KernelFactory deploys at: salt keccak256(initData ‖ salt), the ERC-1967 proxy's init code."""
    create2_salt = keccak256(kernel_initialize_call(guardians) + salt)
    digest = keccak256(b'\xff' + bytes.fromhex(KERNEL_FACTORY[2:]) + create2_salt + KERNEL_PROXY_INIT_CODE_HASH)
    return checksum_address(digest[12:])


def uuid_to_int(value: str) -> int:
    """A NYKNYC id (UUID) as the 128-bit number in its salt."""
    if not isinstance(value, str) or _UUID.fullmatch(value) is None:
        raise ValueError('not a UUID')
    return int(value.replace('-', ''), 16)


def agent_wallet_salt(agent_id: int) -> bytes:
    """keccak256(abi.encode("nyknyc.v2.agent", uint256 agentId)) (spec §14.3)."""
    if not 0 <= agent_id < 1 << 128:
        raise ValueError('an agent id is a 128-bit UUID value')
    return keccak256(abi.encode([_T('string'), _T('uint256')], [AGENT_SALT_DOMAIN, agent_id]))


@dataclass(frozen=True)
class WalletDeployment:
    address: str
    salt: bytes
    #: the original list: a deploy on a new network always uses it (A1)
    initial_guardians: tuple[Guardian, ...]
    factory: str
    factory_data: bytes


def create_agent_wallet(agent_id: int, agent_signer: str, owner_guardians: Sequence[Guardian]) -> WalletDeployment:
    """[the agent key, the owner's keys in order], salt from the agent id (wallet-core `createAgentWallet`)."""
    if not owner_guardians:
        raise ValueError("an agent wallet needs the owner's keys next to the agent's")
    salt = agent_wallet_salt(agent_id)
    guardians = (ecdsa_guardian(agent_signer), *owner_guardians)
    return WalletDeployment(
        address=wallet_address(guardians, salt),
        salt=salt,
        initial_guardians=guardians,
        factory=FACTORY_STAKER,
        factory_data=factory_data(guardians, salt),
    )


@dataclass(frozen=True)
class Call:
    to: str
    value: int
    data: bytes


MODE_SINGLE = bytes(32)
MODE_BATCH = b'\x01' + bytes(31)


def encode_execute(calls: Sequence[Call]) -> bytes:
    """Kernel `execute`: one call = single mode (packed), several = batch mode (abi-encoded executions)."""
    if not calls:
        raise ValueError('no calls to execute')
    if len(calls) == 1:
        call = calls[0]
        packed = bytes.fromhex(address(call.to)[2:]) + call.value.to_bytes(32, 'big') + call.data
        return _EXECUTE + abi.encode([_T('bytes32'), _T('bytes')], [MODE_SINGLE, packed])
    executions = abi.parse_type(
        'tuple[]',
        [
            {'name': 'target', 'type': 'address'},
            {'name': 'value', 'type': 'uint256'},
            {'name': 'callData', 'type': 'bytes'},
        ],
    )
    body = abi.encode([executions], [[(c.to, c.value, c.data) for c in calls]])
    return _EXECUTE + abi.encode([_T('bytes32'), _T('bytes')], [MODE_BATCH, body])


def validator_signature(index: int, signature: bytes) -> bytes:
    """WeightedValidator's list with one entry: abi.encode(bytes[] [index ‖ signature])."""
    if not 0 <= index <= 255:
        raise ValueError('bad guardian index')
    return abi.encode([_T('bytes[]')], [[bytes([index]) + signature]])


def kernel_wrapped_hash(wallet: str, chain_id: int, digest: bytes) -> bytes:
    """What the wallet's key signs so `isValidSignature(digest, …)` accepts it on `chain_id` (never chain 0, A5)."""
    if chain_id <= 0:
        raise ValueError('chainId must be a real chain (A5)')
    return hash_typed_data(
        {
            'domain': {'name': 'Kernel', 'version': '0.3.3', 'chainId': chain_id, 'verifyingContract': wallet},
            'types': {'Kernel': [{'name': 'hash', 'type': 'bytes32'}]},
            'primaryType': 'Kernel',
            'message': {'hash': to_hex(digest)},
        }
    )


def erc1271_signature(validator_sig: bytes) -> bytes:
    """0x00 (Kernel's root validator) ‖ the validator signature."""
    return b'\x00' + validator_sig


def erc6492_signature(factory: str, factory_data_: bytes, signature: bytes) -> bytes:
    """abi.encode(factory, factoryData, signature) ‖ the 6492 magic: for a wallet not on that network yet."""
    return abi.encode([_T('address'), _T('bytes'), _T('bytes')], [factory, factory_data_, signature]) + ERC6492_MAGIC

"""The agent's key as a wallet signer (spec §14.1, invariant E1), like wallet-core's `ecdsa-signer.ts`.

WeightedValidator also accepts an ECDSA key's signature over the `personal_sign` form of a hash (fork tests
`test_T5_*`), so this key signs only digests computed here from data handed over: (1) a userOp (its hash), (2) a
message (Kernel's wrapped ERC-1271 hash), (3) its own `NyknycSigner` registration. There is no method that signs a
given hash or a `personal_sign`, and the key lives only in the closures below: no attribute, no getter, nothing a
generic signer could be built from (`repr`, `vars` and pickling show no key: tested).
"""

from __future__ import annotations

import dataclasses
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from .eip712 import hash_typed_data
from .kernel import (
    EcdsaGuardian,
    Guardian,
    WalletDeployment,
    ecdsa_guardian,
    erc1271_signature,
    erc6492_signature,
    guardian_index,
    kernel_wrapped_hash,
    uuid_to_int,
    validator_signature,
)
from .messages import Message, message_hash
from .secp256k1 import key_address, load_private_key, sign_digest
from .user_op import UserOp, user_op_hash

SIGNER_PURPOSES = ('first signer', 'agent signer')


def signer_registration_hash(purpose: str, account: str, signer: str) -> bytes:
    """EIP-712 `NyknycSigner(string purpose, string account, address signer)`, domain NYKNYC / 1 (spec §14.3)."""
    if purpose not in SIGNER_PURPOSES:
        raise ValueError('unknown signer purpose')
    uuid_to_int(account)
    return hash_typed_data(
        {
            'domain': {'name': 'NYKNYC', 'version': '1'},
            'types': {
                'NyknycSigner': [
                    {'name': 'purpose', 'type': 'string'},
                    {'name': 'account', 'type': 'string'},
                    {'name': 'signer', 'type': 'address'},
                ]
            },
            'primaryType': 'NyknycSigner',
            'message': {'purpose': purpose, 'account': account, 'signer': signer},
        }
    )


def message_challenge(wallet: str, chain_id: int, message: Message) -> bytes:
    """What the key signs for a message: Kernel's wrapped hash of it on this network (§3, A5)."""
    return kernel_wrapped_hash(wallet, chain_id, message_hash(message))


def partner_signature(deployment: WalletDeployment, deployed: bool, validator_sig: bytes) -> bytes:
    """1271, or 6492 around it when the wallet isn't on this network yet."""
    signature = erc1271_signature(validator_sig)
    if deployed:
        return signature
    return erc6492_signature(deployment.factory, deployment.factory_data, signature)


@dataclass(frozen=True, repr=False)
class EcdsaSigner:
    address: str
    guardian: EcdsaGuardian
    #: (op, chain id, the wallet's list on that network read there) → the signed op
    sign_user_op: Callable[[UserOp, int, Sequence[Guardian]], UserOp]
    #: (deployment, deployed there, chain id, message, the list) → the 1271 / 6492 signature
    sign_message: Callable[[WalletDeployment, bool, int, Message, Sequence[Guardian]], bytes]
    #: (purpose, agent id) → the NyknycSigner proof
    sign_registration: Callable[[str, str], bytes]

    def __repr__(self) -> str:
        return f'EcdsaSigner({self.address})'

    def __reduce__(self) -> str | tuple[object, ...]:
        raise TypeError('an agent signer cannot be pickled')


def ecdsa_signer(private_key: bytes) -> EcdsaSigner:
    """Wraps 32 key bytes. Throws on anything that isn't a secp256k1 private key."""
    key = load_private_key(private_key)
    guardian = ecdsa_guardian(key_address(key))

    def sign_user_op(op: UserOp, chain_id: int, guardians: Sequence[Guardian]) -> UserOp:
        index = guardian_index(guardians, guardian)
        signature = sign_digest(key, user_op_hash(op, chain_id))
        return dataclasses.replace(op, signature=validator_signature(index, signature))

    def sign_message(
        deployment: WalletDeployment, deployed: bool, chain_id: int, message: Message, guardians: Sequence[Guardian]
    ) -> bytes:
        index = guardian_index(guardians, guardian)
        challenge = message_challenge(deployment.address, chain_id, message)
        return partner_signature(deployment, deployed, validator_signature(index, sign_digest(key, challenge)))

    def sign_registration(purpose: str, account: str) -> bytes:
        return sign_digest(key, signer_registration_hash(purpose, account, guardian.address))

    return EcdsaSigner(guardian.address, guardian, sign_user_op, sign_message, sign_registration)

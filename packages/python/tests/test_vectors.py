"""The Python SDK computes the same bytes as wallet-core (tests/fixtures/agent-vectors.json, written by wallet-core's
`pnpm agent-vectors` and checked there by agent-vectors.test.ts): keys, ABI, EIP-712, the agent wallet, userOp hashes,
the agent key's signatures byte for byte (RFC 6979), messages, the registration proof, refusals and typed-data
warnings. Plus the older wallet-vectors.json (the fork tests' bytes) for the shared pieces.
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from typing import Any

from nyknyc import abi, kernel, refusals
from nyknyc.chains import AGENT_CHAINS, agent_chain
from nyknyc.eip712 import hash_typed_data
from nyknyc.hexbytes import address, from_hex, keccak256, to_hex
from nyknyc.kernel import (
    Call,
    EcdsaGuardian,
    Guardian,
    PasskeyGuardian,
    create_agent_wallet,
    encode_execute,
    encode_guardian,
    kernel_initialize_call,
    kernel_wrapped_hash,
    uuid_to_int,
    validator_data,
)
from nyknyc.messages import PERMIT2, PersonalMessage, TypedMessage, message_hash, typed_data_warnings
from nyknyc.refusals import agent_call_refusal, agent_recipient_refusal
from nyknyc.secp256k1 import key_address, load_private_key, recover_address
from nyknyc.signer import ecdsa_signer, message_challenge, signer_registration_hash
from nyknyc.user_op import UserOp, apply_gas_quote, user_op_hash, user_op_to_json

FIXTURES = Path(__file__).parent / 'fixtures'
REPO = Path(__file__).parents[3]
V: Any = json.loads((FIXTURES / 'agent-vectors.json').read_text())
W: Any = json.loads((REPO / 'contracts/test/fixtures/wallet-vectors.json').read_text())


def guardian(raw: Any) -> Guardian:
    if raw['type'] == 'ecdsa':
        return EcdsaGuardian(address(raw['address']))
    return PasskeyGuardian(int(raw['x'], 16), int(raw['y'], 16), from_hex(raw['authenticatorIdHash']))


def calls(raw: Any) -> list[Call]:
    return [Call(c['to'], int(c['value']), from_hex(c['data'])) for c in raw]


def gas_quote(raw: Any) -> dict[str, str]:
    """The quote as the API sends it: quantities as 0x-hex."""
    return {k: v if k in ('paymaster', 'paymasterData') else hex(int(v)) for k, v in raw.items()}


AGENT = V['agentWallet']
OWNER_KEYS = [guardian(k) for k in AGENT['ownerKeys']]
DEPLOYMENT = create_agent_wallet(uuid_to_int(AGENT['agentId']), AGENT['agentSigner'], OWNER_KEYS)


class Basics(unittest.TestCase):
    def test_keys_give_their_addresses(self) -> None:
        for key in V['keys']:
            self.assertEqual(key_address(load_private_key(from_hex(key['privateKey']))), key['address'])

    def test_abi_encoding(self) -> None:
        for case in V['abi']:
            types = abi.parse_parameters(case['types'])
            self.assertEqual(to_hex(abi.encode(types, case['values'])), case['encoded'], case['types'])

    def test_function_calls(self) -> None:
        for case in V['functions']:
            data = abi.encode_function_call(case['abi'], case['functionName'], case['args'])
            self.assertEqual(to_hex(data), case['data'])

    def test_human_readable_signatures_give_the_same_calldata(self) -> None:
        approve, ping, register = V['functions']
        self.assertEqual(
            to_hex(
                abi.encode_function_call(
                    'function approve(address spender, uint256 amount)', 'approve', approve['args']
                )
            ),
            approve['data'],
        )
        self.assertEqual(to_hex(abi.encode_function_call('function ping()', 'ping', [])), ping['data'])
        signature = 'function register(string calldata name, (address owner, bytes32[] tags) info) payable'
        self.assertEqual(to_hex(abi.encode_function_call(signature, 'register', register['args'])), register['data'])
        self.assertEqual(
            to_hex(
                abi.encode_function_call(
                    'register(string,tuple(address,bytes32[]))',
                    'register',
                    [register['args'][0], [register['args'][1]['owner'], register['args'][1]['tags']]],
                )
            ),
            register['data'],
        )

    def test_typed_data_hashes(self) -> None:
        for case in V['typedData']:
            self.assertEqual(to_hex(hash_typed_data(case['typedData'])), case['hash'], case['typedData']['primaryType'])

    def test_chains_are_wallet_cores_testnets(self) -> None:
        self.assertEqual([c.chain_id for c in AGENT_CHAINS], [c['chainId'] for c in V['chains']])
        for ours, theirs in zip(AGENT_CHAINS, V['chains'], strict=True):
            self.assertEqual(ours.name, theirs['name'])
            self.assertEqual(
                (ours.native_symbol, ours.native_decimals), (theirs['nativeSymbol'], theirs['nativeDecimals'])
            )
            self.assertEqual(ours.default_rpc, theirs['defaultRpc'])
            self.assertEqual(
                [(s.symbol, s.address, s.decimals) for s in ours.stablecoins],
                [(s['symbol'], s['address'], s['decimals']) for s in theirs['stablecoins']],
            )

    def test_constants_are_wallet_cores(self) -> None:
        c = V['constants']
        self.assertEqual(kernel.ENTRY_POINT, c['entryPoint'])
        self.assertEqual(kernel.KERNEL_FACTORY, c['kernelFactory'])
        self.assertEqual(kernel.FACTORY_STAKER, c['factoryStaker'])
        self.assertEqual(to_hex(kernel.KERNEL_PROXY_INIT_CODE_HASH), c['kernelProxyInitCodeHash'])
        self.assertEqual(kernel.WEIGHTED_VALIDATOR, c['weightedValidator'])
        self.assertEqual(kernel.WEIGHTED_ECDSA_VALIDATOR, c['weightedEcdsaValidator'])
        self.assertEqual(kernel.RECOVERY_ACTION, c['recoveryAction'])
        self.assertEqual(kernel.MAX_GUARDIANS, c['maxGuardians'])
        self.assertEqual(kernel.GUARDIAN_THRESHOLD, c['guardianThreshold'])
        self.assertEqual(kernel.GUARDIAN_WEIGHT, c['guardianWeight'])
        self.assertEqual(kernel.AGENT_SALT_DOMAIN, c['agentSaltDomain'])
        self.assertEqual(PERMIT2, c['permit2'])
        self.assertEqual(refusals.ZENLAND_FACTORIES, {int(k): v for k, v in c['zenlandFactories'].items()})
        self.assertEqual([to_hex(s) for s in refusals.ZENLAND_PERMIT_SELECTORS], c['zenlandPermitSelectors'])


class AgentWallet(unittest.TestCase):
    def test_the_agent_wallet_is_wallet_cores(self) -> None:
        # viem keeps checksummed addresses' case inside bytes: compare hex case-insensitively.
        self.assertEqual(to_hex(validator_data(DEPLOYMENT.initial_guardians)), AGENT['validatorData'].lower())
        self.assertEqual(to_hex(kernel_initialize_call(DEPLOYMENT.initial_guardians)), AGENT['initializeCall'].lower())
        self.assertEqual(to_hex(DEPLOYMENT.salt), AGENT['salt'])
        self.assertEqual(DEPLOYMENT.factory, AGENT['factory'])
        self.assertEqual(to_hex(DEPLOYMENT.factory_data), AGENT['factoryData'].lower())
        self.assertEqual(DEPLOYMENT.address, AGENT['address'])

    def test_the_older_vectors_agent_wallet(self) -> None:
        ecdsa = W['ecdsa']
        phone = W['passkeys'][0]
        owner = PasskeyGuardian(int(phone['x'], 16), int(phone['y'], 16), from_hex(phone['authenticatorIdHash']))
        self.assertEqual(to_hex(encode_guardian(owner)), phone['guardian'])
        deployment = create_agent_wallet(int(ecdsa['agentId'], 16), ecdsa['agentAddress'], [owner])
        self.assertEqual(to_hex(deployment.salt), ecdsa['agentWalletSalt'])
        self.assertEqual(
            to_hex(kernel_initialize_call(deployment.initial_guardians)), ecdsa['agentWalletInitializeCall'].lower()
        )
        self.assertEqual(deployment.address, ecdsa['agentWalletAddress'])

    def test_the_older_vectors_calls_and_passkey_wallet(self) -> None:
        c = W['calls']
        self.assertEqual(
            to_hex(encode_execute([Call(c['singleTo'], int(c['singleValue'], 16), b'')])), c['singleCallData']
        )
        batch = [
            Call('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 0, from_hex('0x095ea7b3')),
            Call('0x00000000000000000000000000000000000b0b0b', 1, from_hex('0xdeadbeef')),
        ]
        self.assertEqual(to_hex(encode_execute(batch)), c['batchCallData'])
        self.assertEqual(
            to_hex(
                kernel_wrapped_hash(
                    W['wallet']['address'], int(W['message']['chainId'], 16), from_hex(W['message']['hash'])
                )
            ),
            W['message']['wrapped'],
        )

    def test_user_op_hashes_and_signatures(self) -> None:
        signer = ecdsa_signer(from_hex(AGENT['agentKey']))
        for case in V['userOps']:
            built = UserOp(
                sender=DEPLOYMENT.address,
                nonce=int(case['nonce']),
                call_data=encode_execute(calls(case['calls'])),
                factory=None if case['deployed'] else DEPLOYMENT.factory,
                factory_data=None if case['deployed'] else DEPLOYMENT.factory_data,
            )
            self.assertEqual(to_hex(built.call_data), case['callData'])
            quoted = apply_gas_quote(built, gas_quote(case['quote']))
            self.assertEqual(to_hex(user_op_hash(quoted, case['chainId'])), case['hash'])
            signed = signer.sign_user_op(quoted, case['chainId'], DEPLOYMENT.initial_guardians)
            lower = {k: v.lower() for k, v in case['signed'].items()}
            self.assertEqual({k: v.lower() for k, v in user_op_to_json(signed).items()}, lower)
            self.assertEqual(user_op_to_json(signed)['signature'], case['signed']['signature'])

    def test_messages(self) -> None:
        signer = ecdsa_signer(from_hex(AGENT['agentKey']))
        for case in V['messages']:
            if 'typedData' in case:
                message: PersonalMessage | TypedMessage = TypedMessage(case['typedData'])
            elif isinstance(case['message'], str):
                message = PersonalMessage(case['message'])
            else:
                message = PersonalMessage(from_hex(case['message']['raw']))
            self.assertEqual(to_hex(message_hash(message)), case['hash'])
            self.assertEqual(to_hex(message_challenge(DEPLOYMENT.address, case['chainId'], message)), case['challenge'])
            signature = signer.sign_message(
                DEPLOYMENT, case['deployed'], case['chainId'], message, DEPLOYMENT.initial_guardians
            )
            self.assertEqual(to_hex(signature), case['signature'].lower())

    def test_registration(self) -> None:
        r = V['registration']
        self.assertEqual(to_hex(signer_registration_hash(r['purpose'], r['account'], r['signer'])), r['hash'])
        proof = ecdsa_signer(from_hex(AGENT['agentKey'])).sign_registration(r['purpose'], r['account'])
        self.assertEqual(to_hex(proof), r['proof'])
        self.assertEqual(recover_address(from_hex(r['hash']), proof), r['signer'])

    def test_refusals_match_wallet_core(self) -> None:
        for case in V['refusals']:
            refused = agent_call_refusal(calls(case['calls']), case['wallet'], agent_chain(case['chainId']))
            self.assertEqual(refused is not None, case['refused'], case['what'])

    def test_recipient_rules_match_wallet_core(self) -> None:
        for case in V['recipients']:
            refused = agent_recipient_refusal(calls(case['calls']), case['allowed'], case['allowPermit'])
            self.assertEqual(refused is not None, case['refused'], (case['what'], case['allowed'], case['allowPermit']))

    def test_typed_data_warnings_match_wallet_core(self) -> None:
        for case in V['typedDataChecks']:
            warnings = typed_data_warnings(case['typedData'], agent_chain(case['chainId']))
            self.assertEqual(warnings, [w for w in case['warnings'] if w != 'not-zenland'], case['typedData'])


class Keccak(unittest.TestCase):
    def test_known_digests(self) -> None:
        self.assertEqual(keccak256(b'').hex(), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')


if __name__ == '__main__':
    unittest.main()

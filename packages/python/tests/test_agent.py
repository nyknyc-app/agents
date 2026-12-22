"""The SDK against a fake NYKNYC API (in memory, through `fetch`) and a fake chain: registration with the key's proof,
the owner check against a lying API, the op flow (T1: hash computed here, a quote for another op refused), E1 by name,
the agent's refusals before anything is quoted, messages and permits; the same cases as @nyknyc/agent's agent.test.ts.
The real API and the real contracts: `just agent-e2e` (apps/api scripts/agent-python-e2e.ts).
"""

from __future__ import annotations

import pickle
import secrets
import unittest
from typing import Any

from fakes import (
    API_KEY,
    LAPTOP,
    OWNER_WALLET,
    PHONE,
    RECIPIENT,
    SEPOLIA,
    FakeApi,
    FakeWallet,
    fake_chain,
)

from nyknyc import AgentOptions, AgentWallet, ApiRefusal, KeyEnv, open_wallet, secp256k1
from nyknyc.abi import decode, parse_type
from nyknyc.hexbytes import from_hex, keccak256, to_hex
from nyknyc.kernel import WEIGHTED_VALIDATOR, create_agent_wallet, uuid_to_int
from nyknyc.messages import PersonalMessage
from nyknyc.secp256k1 import recover_address
from nyknyc.signer import message_challenge
from nyknyc.user_op import user_op_hash

AGENT_ID = '7a9e0c1d-2b3c-4d5e-9f01-23456789abcd'


def new_key() -> str:
    return '0x' + secrets.token_bytes(32).hex()


def open_with(
    api: FakeApi,
    private_key: str | None = None,
    chain_wallets: list[FakeWallet] | None = None,
    **extra: Any,
) -> tuple[AgentWallet, list[str], str]:
    lines: list[str] = []
    key = private_key or new_key()
    chain = fake_chain(chain_wallets or [], receipts=api.receipts)
    options: dict[str, Any] = {
        'api_key': API_KEY,
        'owner_wallet': OWNER_WALLET,
        'key': KeyEnv(key),
        'fetch': api.fetch,
        'reader': lambda _: chain,
        'log': lines.append,
        'wait_timeout_s': 1.0,
        'wait_poll_s': 0.001,
    }
    options.update(extra)
    return open_wallet(AgentOptions(**options)), lines, key


def key_address(key: str) -> str:
    return secp256k1.key_address(secp256k1.load_private_key(from_hex(key)))


class Opening(unittest.TestCase):
    def test_registers_the_key_with_its_proof_and_checks_the_wallet_itself(self) -> None:
        api = FakeApi()
        wallet, lines, key = open_with(api)
        signer = key_address(key)
        self.assertEqual(api.signer, signer)
        self.assertEqual(wallet.signer_address, signer)
        self.assertEqual(wallet.address, create_agent_wallet(uuid_to_int(AGENT_ID), signer, [PHONE]).address)
        log = '\n'.join(lines)
        self.assertIn("the owner wallet's original keys", log)
        self.assertIn(f'NYKNYC_AGENT_WALLET={wallet.address}', log)
        # Reopening: no second registration.
        open_with(api, key)
        self.assertEqual(len([c for c in api.calls if c.endswith('/register')]), 1)
        # The API key went only into the Authorization header, the key nowhere.
        self.assertTrue(all(h['authorization'] == f'Bearer {API_KEY}' for h in api.headers))
        self.assertFalse(any(key[2:].encode() in b for b in api.bodies))
        self.assertFalse(any(key[2:] in line or API_KEY in line for line in lines))

    def test_refuses_a_lying_apis_extra_key_next_to_the_owners(self) -> None:
        with self.assertRaisesRegex(ValueError, "aren't the owner wallet's keys"):
            open_with(FakeApi(lie='extra-owner-key'))

    def test_refuses_an_agent_of_another_owner_wallet(self) -> None:
        with self.assertRaisesRegex(ValueError, 'not NYKNYC_OWNER_WALLET'):
            open_with(FakeApi(lie='other-owner'))

    def test_checks_the_owners_on_chain_list_where_it_is_deployed(self) -> None:
        deployed_owner = FakeWallet(OWNER_WALLET, [PHONE, LAPTOP])
        _, lines, _ = open_with(FakeApi(owner_keys=[PHONE, LAPTOP]), chain_wallets=[deployed_owner])
        self.assertIn("the owner wallet's keys on", '\n'.join(lines))
        # AG9 S5: registered before the owner added the laptop (unpinned): every key of the half is still the owner's.
        _, lines, _ = open_with(FakeApi(), chain_wallets=[deployed_owner])
        self.assertIn("the owner wallet's keys on", '\n'.join(lines))
        # A key the owner wallet doesn't list now (removed, or the API's own): refused.
        with self.assertRaisesRegex(ValueError, "aren't the owner wallet's keys"):
            open_with(FakeApi(owner_keys=[PHONE, LAPTOP]), chain_wallets=[FakeWallet(OWNER_WALLET, [PHONE])])
        # A list breaking A3 on-chain is never accepted.
        with self.assertRaises((ValueError, ConnectionError)):
            open_with(FakeApi(), chain_wallets=[FakeWallet(OWNER_WALLET, [PHONE], threshold=0)])

    def test_compares_only_the_address_once_pinned(self) -> None:
        api = FakeApi()
        key = new_key()
        wallet, _, _ = open_with(api, key)
        with self.assertRaisesRegex(ValueError, 'this key was checked with'):
            open_with(api, key, key=KeyEnv(key, '0x1111111111111111111111111111111111111111'))
        _, lines, _ = open_with(api, key, key=KeyEnv(key, wallet.address))
        self.assertNotIn('signers =', '\n'.join(lines))


class E1(unittest.TestCase):
    def test_signs_the_user_op_hash_itself_never_its_personal_sign_form(self) -> None:
        api = FakeApi()
        wallet, _, key = open_with(api)
        result = wallet.send(chain='sepolia', to=RECIPIENT, amount='0.01')
        self.assertTrue(result.success)
        self.assertEqual(result.payer, 'owner')
        (entries,) = decode([parse_type('uint256')], from_hex(api.sent[0]['signature'])[:32])
        raw_signature = from_hex(api.sent[0]['signature'])
        # abi.encode(bytes[] [index ‖ signature]): one entry of 66 bytes at the end.
        entry = raw_signature[128 : 128 + 66]
        self.assertEqual(entries, 32)
        self.assertEqual(entry[0], 0)  # index 0: the agent key
        digest = user_op_hash(api.quotes[0], SEPOLIA)
        self.assertEqual(recover_address(digest, entry[1:]), key_address(key))
        prefixed = keccak256(b'\x19Ethereum Signed Message:\n32' + digest)
        self.assertNotEqual(recover_address(prefixed, entry[1:]), key_address(key))

    def test_signs_a_message_over_kernels_wrapped_hash_never_the_message_itself(self) -> None:
        api = FakeApi()
        wallet, lines, key = open_with(api)
        message = bytes([0xEE] * 32)  # a 32-byte value, the T5 trap
        signature = wallet.sign_message(chain='sepolia', message=message, allow_permit=True)  # AG9 S6: 32 raw bytes
        self.assertTrue(signature.endswith('64926492' * 8))  # not deployed yet: ERC-6492
        challenge = message_challenge(wallet.address, SEPOLIA, PersonalMessage(message))
        self.assertNotEqual(challenge, keccak256(b'\x19Ethereum Signed Message:\n32' + message))
        self.assertEqual(api.reports, [{'kind': 'message', 'chainId': SEPOLIA, 'summary': 'Signed 32 bytes of data'}])
        # The key isn't anywhere on the wallet object.
        shown = f'{wallet!r} {wallet!s} {dir(wallet)} {[repr(getattr(wallet, a, None)) for a in dir(wallet)]}'
        self.assertNotIn(key[2:], shown)
        self.assertNotIn(key[2:], '\n'.join(lines))
        with self.assertRaises(TypeError):
            pickle.dumps(wallet)
        with self.assertRaises(AttributeError):
            wallet.address = RECIPIENT
        for name in ('sign_digest', 'sign_hash', 'personal_sign', 'private_key', 'key', 'account'):
            self.assertFalse(hasattr(wallet, name), name)


class LandedOnChain(unittest.TestCase):
    """AG9 S11b: "Done" only once the chain shows the op."""

    def test_a_transaction_the_api_names_that_doesnt_carry_the_op_is_refused(self) -> None:
        wallet, lines, _ = open_with(FakeApi(lie='not-landed'))
        with self.assertRaisesRegex(ValueError, "doesn't carry it: not trusting the answer"):
            wallet.send(chain='sepolia', to=RECIPIENT, amount='0.01')
        self.assertNotIn('Done on', '\n'.join(lines))

    def test_the_chain_says_reverted_where_the_api_says_success(self) -> None:
        wallet, lines, _ = open_with(FakeApi(lie='hides-revert'))
        result = wallet.send(chain='sepolia', to=RECIPIENT, amount='0.01')
        self.assertFalse(result.success)
        self.assertIn('FAILED on', '\n'.join(lines))

    def test_a_transaction_the_rpc_doesnt_have_waits_then_says_so(self) -> None:
        api = FakeApi()
        wallet, _, _ = open_with(api, wait_timeout_s=0.02)
        # The RPC never sees the transaction: the fake chain reads another dict than the one the API fills.
        api.receipts = {}
        with self.assertRaisesRegex(TimeoutError, "doesn't show that transaction"):
            wallet.send(chain='sepolia', to=RECIPIENT, amount='0.01')


class Refusals(unittest.TestCase):
    def test_refuses_a_call_that_changes_the_wallets_keys(self) -> None:
        api = FakeApi()
        wallet, _, _ = open_with(api)
        with self.assertRaisesRegex(ValueError, 'refused'):
            wallet.call(
                chain='sepolia',
                to=WEIGHTED_VALIDATOR,
                abi='function renew(bytes data)',
                function_name='renew',
                args=['0x'],
            )
        with self.assertRaisesRegex(ValueError, 'refused'):
            wallet.call(
                chain='sepolia',
                to=wallet.address,
                abi='function upgradeTo(address)',
                function_name='upgradeTo',
                args=[RECIPIENT],
            )
        self.assertEqual(api.quotes, [])

    def test_refuses_a_quote_for_another_op_and_sends_nothing(self) -> None:
        api = FakeApi(lie='other-hash')
        wallet, _, _ = open_with(api)
        with self.assertRaisesRegex(ValueError, 'not signing it'):
            wallet.send(chain='sepolia', to=RECIPIENT, amount='1')
        self.assertEqual(api.sent, [])

    def test_takes_only_gas_and_paymaster_fields_from_a_quote(self) -> None:
        api = FakeApi(lie='quote-extra-field')
        wallet, _, _ = open_with(api)
        with self.assertRaisesRegex(ValueError, 'other fields than gas and paymaster'):
            wallet.send(chain='sepolia', to=RECIPIENT, amount='1')
        self.assertEqual(api.sent, [])

    def test_keeps_to_allowed_recipients_testnets_and_sane_amounts(self) -> None:
        api = FakeApi()
        wallet, _, _ = open_with(api, allowed_recipients=['0x00000000000000000000000000000000000000bb'])
        with self.assertRaisesRegex(ValueError, "not in this agent's allowed recipients"):
            wallet.send(chain='sepolia', to=RECIPIENT, amount='1')
        with self.assertRaisesRegex(ValueError, 'testnets only'):
            wallet.send(chain='base', to=RECIPIENT, amount='1')
        with self.assertRaisesRegex(ValueError, 'testnets only'):
            wallet.send(chain=1, to=RECIPIENT, amount='1')
        with self.assertRaisesRegex(ValueError, '6 decimals'):
            wallet.send(
                chain='sepolia', to='0x00000000000000000000000000000000000000bb', amount='0.0000001', token='USDC'
            )
        with self.assertRaisesRegex(ValueError, 'never a float'):
            wallet.send(chain='sepolia', to='0x00000000000000000000000000000000000000bb', amount=0.1)  # type: ignore[arg-type]
        with self.assertRaisesRegex(ValueError, 'not an Ethereum address'):
            wallet.send(chain='sepolia', to='0x00000000000000000000000000000000000000Bb', amount='1')
        self.assertEqual(api.quotes, [])

    def test_applies_the_allow_list_inside_a_call_and_asks_allow_permit_for_approvals(self) -> None:
        # AG9 S2: listing the token is not enough; the payee and the spender inside the call count too.
        usdc = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
        friend = '0x00000000000000000000000000000000000000bb'
        abi = 'function transfer(address to, uint256 amount)'
        approve = 'function approve(address spender, uint256 amount)'
        api = FakeApi()
        wallet, _, _ = open_with(api, allowed_recipients=[usdc, friend])
        with self.assertRaisesRegex(ValueError, "pays 0x.*not in this agent's allowed recipients"):
            wallet.call(chain='sepolia', to=usdc, abi=abi, function_name='transfer', args=[RECIPIENT, 1])
        with self.assertRaisesRegex(ValueError, "take the wallet's tokens"):
            wallet.call(
                chain='sepolia', to=usdc, abi=approve, function_name='approve', args=[RECIPIENT, 1], allow_permit=True
            )
        self.assertEqual(api.quotes, [])
        free_api = FakeApi()
        free, _, _ = open_with(free_api)
        with self.assertRaisesRegex(ValueError, 'allow_permit'):
            free.call(chain='sepolia', to=usdc, abi=approve, function_name='approve', args=[RECIPIENT, 1])
        self.assertEqual(free_api.quotes, [])

    def test_refuses_a_raw_32_byte_message_unless_allow_permit(self) -> None:
        api = FakeApi()
        wallet, _, _ = open_with(api)
        with self.assertRaisesRegex(ValueError, '32 raw bytes'):
            wallet.sign_message(chain='sepolia', message=bytes(32))
        wallet.sign_message(chain='sepolia', message=bytes(31))
        wallet.sign_message(chain='sepolia', message='x' * 32)

    def test_refuses_a_permit_unless_asked_and_typed_data_for_another_network(self) -> None:
        api = FakeApi()
        wallet, _, _ = open_with(api)
        permit: dict[str, Any] = {
            'domain': {
                'name': 'USDC',
                'version': '2',
                'chainId': SEPOLIA,
                'verifyingContract': '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
            },
            'types': {
                'Permit': [
                    {'name': 'owner', 'type': 'address'},
                    {'name': 'spender', 'type': 'address'},
                    {'name': 'value', 'type': 'uint256'},
                    {'name': 'nonce', 'type': 'uint256'},
                    {'name': 'deadline', 'type': 'uint256'},
                ]
            },
            'primaryType': 'Permit',
            'message': {'owner': wallet.address, 'spender': RECIPIENT, 'value': 1, 'nonce': 0, 'deadline': 1},
        }
        with self.assertRaisesRegex(ValueError, 'token permission'):
            wallet.sign_typed_data(chain='sepolia', typed_data=permit)
        wallet.sign_typed_data(chain='sepolia', typed_data=permit, allow_permit=True)
        self.assertEqual(
            api.reports,
            [
                {
                    'kind': 'typed-data',
                    'chainId': SEPOLIA,
                    'domain': permit['domain'],
                    'primaryType': 'Permit',
                    'summary': 'Signed Permit for USDC',
                }
            ],
        )
        with self.assertRaisesRegex(ValueError, 'for network 1'):
            wallet.sign_typed_data(
                chain='sepolia', typed_data={**permit, 'domain': {**permit['domain'], 'chainId': 1}}, allow_permit=True
            )

    def test_a_paused_agent_gets_the_apis_refusal_in_plain_words(self) -> None:
        api = FakeApi()
        wallet, _, key = open_with(api)
        api.status = 'paused'
        with self.assertRaises(ApiRefusal) as caught:
            wallet.send(chain='sepolia', to=RECIPIENT, amount='0.01')
        self.assertEqual(caught.exception.code, 'agent_paused')
        self.assertIn('paused this agent', str(caught.exception))
        _, again, _ = open_with(api, key)
        self.assertIn('The owner paused this agent', '\n'.join(again))

    def test_signers_name_the_agent_and_the_owners_keys(self) -> None:
        api = FakeApi(owner_keys=[PHONE])
        wallet, _, key = open_with(api)
        signers = wallet.signers(chain='sepolia')
        self.assertEqual((signers[0].kind, signers[0].id), ('agent', key_address(key)))
        self.assertEqual(signers[1].kind, 'owner passkey')
        self.assertEqual(signers[1].id, to_hex(PHONE.authenticator_id_hash))
        self.assertEqual(wallet.chains, ['sepolia', 'arbitrum-sepolia', 'base-sepolia'])
        balances = wallet.balances(chain='base-sepolia')
        self.assertEqual([(b.symbol, b.amount) for b in balances], [('ETH', '0'), ('USDC', '0')])


if __name__ == '__main__':
    unittest.main()

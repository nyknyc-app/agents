"""Edges of the hand-written pieces the vectors don't reach: refusals of bad values (ranges, sizes, checksums), the
signature parser, A3/E2, a strict quote, amounts, the settings."""

from __future__ import annotations

import unittest
from typing import ClassVar

from fakes import user_operation_event_log

from nyknyc import abi
from nyknyc.config import ENV_NAMES, options_from_env
from nyknyc.hexbytes import address, is_address
from nyknyc.kernel import EcdsaGuardian, ecdsa_guardian, validator_data
from nyknyc.key import KeyEnv, KeyFile
from nyknyc.rpc import http_transport, user_op_success
from nyknyc.tokens import Token, format_amount, parse_amount
from nyknyc.user_op import UserOp, apply_gas_quote

T = abi.parse_type


class Abi(unittest.TestCase):
    def test_refuses_values_out_of_range_or_of_the_wrong_kind(self) -> None:
        bad = [
            ('uint8', 256),
            ('uint8', -1),
            ('int8', 128),
            ('int8', -129),
            ('uint256', True),
            ('uint256', 1.5),
            ('uint256', '0x10'),
            ('bool', 1),
            ('bytes4', '0xdeadbe'),
            ('bytes4', 'deadbeef'),
            ('bytes', '0x123'),
            ('address', '0x1234'),
            ('string', b'x'),
            ('uint8[2]', [1]),
        ]
        for type_name, value in bad:
            with self.assertRaises(ValueError, msg=f'{type_name} {value!r}'):
                abi.encode([T(type_name)], [value])

    def test_refuses_unknown_types(self) -> None:
        for type_name in ('uint7', 'uint264', 'bytes33', 'bytes0', 'fixed128x18', 'tuple', 'address[0]', 'Mail'):
            with self.assertRaises(ValueError, msg=type_name):
                T(type_name)

    def test_tuples_by_name_need_exactly_their_fields(self) -> None:
        t = T('tuple', [{'name': 'a', 'type': 'uint8'}, {'name': 'b', 'type': 'bool'}])
        self.assertEqual(abi.encode([t], [{'a': 1, 'b': True}]), abi.encode([t], [[1, True]]))
        with self.assertRaises(ValueError):
            abi.encode([t], [{'a': 1}])
        with self.assertRaises(ValueError):
            abi.encode([t], [{'a': 1, 'b': True, 'c': 2}])

    def test_signatures(self) -> None:
        item = abi.parse_signature('function f(uint x, (address,bytes)[] calldata ys, bool) external returns (uint)')
        inputs = item['inputs']
        assert isinstance(inputs, list)
        self.assertEqual(
            [t.canonical() for t in abi.parse_parameters(inputs)], ['uint256', '(address,bytes)[]', 'bool']
        )
        for broken in ('function f(uint', 'f)', 'function (uint)', 'function f(uint a b c)'):
            with self.assertRaises(ValueError, msg=broken):
                abi.parse_signature(broken)
        with self.assertRaisesRegex(ValueError, 'not in the ABI'):
            abi.encode_function_call('function f(uint)', 'g', [1])

    def test_decode_refuses_out_of_bounds(self) -> None:
        with self.assertRaises(ValueError):
            abi.decode([T('uint8')], (256).to_bytes(32, 'big'))
        with self.assertRaises(ValueError):
            abi.decode([T('string')], (32).to_bytes(32, 'big') + (99).to_bytes(32, 'big'))
        with self.assertRaises(ValueError):
            abi.decode([T('uint256')], b'\x00' * 31)


class Addresses(unittest.TestCase):
    def test_checksums(self) -> None:
        self.assertTrue(is_address('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'))
        self.assertTrue(is_address('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'))
        self.assertFalse(is_address('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'))
        self.assertEqual(
            address('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
        )


class GuardianSets(unittest.TestCase):
    def test_a3_and_e2(self) -> None:
        one = ecdsa_guardian('0x1111111111111111111111111111111111111111')
        with self.assertRaisesRegex(ValueError, 'no-guardians'):
            validator_data([])
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            validator_data([one, one])
        with self.assertRaisesRegex(ValueError, 'too-many'):
            validator_data([ecdsa_guardian(f'0x{i:040x}') for i in range(1, 12)])
        with self.assertRaisesRegex(ValueError, 'zero'):
            ecdsa_guardian('0x' + '00' * 20)
        with self.assertRaisesRegex(ValueError, 'zero-address'):
            validator_data([EcdsaGuardian('0x' + '00' * 20)])


class Amounts(unittest.TestCase):
    def test_decimal_strings_only(self) -> None:
        usdc = Token('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 'USDC', 6)
        self.assertEqual(parse_amount('2.5', usdc), 2_500_000)
        self.assertEqual(parse_amount(' 1 ', usdc), 1_000_000)
        self.assertEqual(parse_amount('0.000001', usdc), 1)
        # Only ASCII digits (AG9 S7): Python's \d also takes U+09EA (a Bengali 4 that looks like an 8) and full-width
        # digits.
        for bad in ('0', '0.0', '-1', '1e6', '.5', '1.', '1,5', '', '\u09ea', '\uff11\uff10\uff10.5', '1.\uff15'):
            with self.assertRaises(ValueError, msg=bad):
                parse_amount(bad, usdc)
        self.assertEqual(format_amount(2_500_000, usdc), '2.5')
        self.assertEqual(format_amount(0, usdc), '0')
        self.assertEqual(format_amount(10**18, Token(None, 'ETH', 18)), '1')


class GasQuote(unittest.TestCase):
    QUOTE: ClassVar[dict[str, str]] = {
        'callGasLimit': '0x1',
        'verificationGasLimit': '0x1',
        'preVerificationGas': '0x1',
        'maxFeePerGas': '0x1',
        'maxPriorityFeePerGas': '0x1',
        'paymaster': '0x' + '77' * 20,
        'paymasterData': '0x',
        'paymasterVerificationGasLimit': '0x1',
        'paymasterPostOpGasLimit': '0x1',
    }

    def test_refuses_no_paymaster_the_zero_address_and_the_wallet(self) -> None:
        op = UserOp(sender='0x' + '11' * 20, nonce=0, call_data=b'')
        self.assertEqual(apply_gas_quote(op, self.QUOTE).paymaster, '0x' + '77' * 20)
        # AG9 S1: EntryPoint v0.7 reads a zero paymaster as none and takes the gas from the wallet's ETH.
        with self.assertRaisesRegex(ValueError, 'no paymaster'):
            apply_gas_quote(op, {**self.QUOTE, 'paymaster': '0x' + '00' * 20})
        with self.assertRaisesRegex(ValueError, 'own paymaster'):
            apply_gas_quote(op, {**self.QUOTE, 'paymaster': op.sender})
        with self.assertRaises(ValueError):
            apply_gas_quote(op, {k: v for k, v in self.QUOTE.items() if k != 'paymaster'})


class Settings(unittest.TestCase):
    BASE: ClassVar[dict[str, str]] = {'NYKNYC_API_KEY': 'nyk_test_' + 'A' * 43, 'NYKNYC_OWNER_WALLET': '0x' + '11' * 20}

    def test_reads_the_same_variables_as_the_node_sdk(self) -> None:
        options = options_from_env(
            {
                **self.BASE,
                'NYKNYC_AGENT_KEY_FILE': '/tmp/agent.json',
                'NYKNYC_RPC_BASE_SEPOLIA': 'https://base.example/key',
                'NYKNYC_ALLOWED_RECIPIENTS': '0x' + '22' * 20 + ', 0x' + '33' * 20,
                'NYKNYC_API_URL': 'http://127.0.0.1:8787',
            }
        )
        self.assertEqual(options.key, KeyFile('/tmp/agent.json'))
        self.assertEqual(dict(options.rpc_urls), {84_532: 'https://base.example/key'})
        self.assertEqual(list(options.allowed_recipients), ['0x' + '22' * 20, '0x' + '33' * 20])
        self.assertEqual(options.api_url, 'http://127.0.0.1:8787')
        self.assertEqual(len(ENV_NAMES), 10)

    def test_errors_name_the_variable_never_the_value(self) -> None:
        secret = '0x' + 'cd' * 32
        with self.assertRaisesRegex(ValueError, 'exactly one of'):
            options_from_env({**self.BASE, 'NYKNYC_AGENT_KEY_FILE': '/tmp/a', 'NYKNYC_AGENT_KEY': secret})
        with self.assertRaisesRegex(ValueError, 'NYKNYC_API_KEY is missing'):
            options_from_env({'NYKNYC_OWNER_WALLET': '0x' + '11' * 20, 'NYKNYC_AGENT_KEY': secret})
        options = options_from_env({**self.BASE, 'NYKNYC_AGENT_KEY': secret})
        self.assertIsInstance(options.key, KeyEnv)
        self.assertNotIn('cdcd', repr(options))
        self.assertNotIn('AAAA', repr(options))
        with self.assertRaisesRegex(ValueError, 'NYKNYC_RPC_SEPOLIA is missing or not valid'):
            options_from_env({**self.BASE, 'NYKNYC_AGENT_KEY': secret, 'NYKNYC_RPC_SEPOLIA': 'not a url'})


class RpcUrls(unittest.TestCase):
    def test_https_only_http_for_localhost(self) -> None:
        # AG9 S11: the RPC answers what the SDK signs over; the error never quotes the URL (a provider key).
        http_transport('https://rpc.example/key123', 'Sepolia')
        http_transport('http://127.0.0.1:8545', 'Sepolia')
        http_transport('http://localhost:8545', 'Sepolia')
        for url in ('http://rpc.example/key123', 'ftp://rpc.example', 'rpc.example'):
            with self.assertRaisesRegex(ValueError, 'must be https') as caught:
                http_transport(url, 'Sepolia')
            self.assertNotIn('key123', str(caught.exception))


if __name__ == '__main__':
    unittest.main()


class UserOpEvent(unittest.TestCase):
    """AG9 S11b: only the EntryPoint's own event for exactly this hash counts (= wallet-core `findUserOpOutcome`)."""

    def test_reads_only_the_entry_points_event_for_this_hash(self) -> None:
        mine, other = '0x' + '11' * 32, '0x' + '22' * 32
        sender = '0x00000000000000000000000000000000000a0001'
        self.assertIsNone(user_op_success([user_operation_event_log(other, sender, True)], mine))
        forged = {**user_operation_event_log(mine, sender, True), 'address': sender}
        self.assertIsNone(user_op_success([forged], mine))
        logs = [user_operation_event_log(other, sender, True), user_operation_event_log(mine, sender, False)]
        self.assertIs(user_op_success(logs, mine), False)
        with self.assertRaises(ConnectionError):
            user_op_success([user_operation_event_log(mine, sender, True)] * 2, mine)

"""The agent key file (spec §14.3, E3), like @nyknyc/agent's key.test.ts; the same file format as the Node SDK."""

from __future__ import annotations

import json
import os
import stat
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path
from unittest import mock

from nyknyc.key import KeyEnv, KeyFile, create_key_file, load_key

WALLET = '0x1111111111111111111111111111111111111111'
SECRET = '0x' + 'ab' * 32


def frame_locals_hold(error: BaseException, secret: str) -> bool:
    """True when any frame of the error's traceback (as a crash reporter captures them) holds the key in a local."""
    tb = error.__traceback__
    needle = secret[2:].lower()
    while tb is not None:
        for value in tb.tb_frame.f_locals.values():
            if needle in repr(value).lower() or (isinstance(value, bytes) and needle in value.hex()):
                return True
        tb = tb.tb_next
    return False


def raised(run: Callable[[], object]) -> BaseException:
    try:
        run()
    except Exception as error:  # noqa: BLE001 - the test inspects whatever was raised
        return error
    raise AssertionError('nothing was raised')


class KeyFiles(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.TemporaryDirectory()
        self.file = str(Path(self.dir.name) / 'agent.key.json')

    def tearDown(self) -> None:
        self.dir.cleanup()

    def test_made_with_mode_0600_and_never_overwritten(self) -> None:
        create_key_file(self.file)
        self.assertEqual(stat.S_IMODE(os.stat(self.file).st_mode), 0o600)
        first = Path(self.file).read_text()
        with self.assertRaisesRegex(FileExistsError, 'never overwrites'):
            create_key_file(self.file)
        self.assertEqual(Path(self.file).read_text(), first)
        content = json.loads(first)
        self.assertEqual(set(content), {'version', 'privateKey', 'wallet'})
        key = load_key(KeyFile(self.file))
        self.assertEqual(len(key.private_key), 32)
        self.assertIsNone(key.wallet)
        self.assertNotIn(content['privateKey'][2:], repr(key))

    def test_pins_the_checked_wallet_next_to_the_key_once(self) -> None:
        create_key_file(self.file)
        key = load_key(KeyFile(self.file))
        self.assertEqual(key.pin(WALLET), 'written')
        self.assertEqual(stat.S_IMODE(os.stat(self.file).st_mode), 0o600)
        again = load_key(KeyFile(self.file))
        self.assertEqual(again.private_key, key.private_key)
        self.assertEqual(again.wallet, WALLET)
        with self.assertRaisesRegex(ValueError, 'already names another wallet'):
            again.pin('0x2222222222222222222222222222222222222222')
        self.assertEqual([p.name for p in Path(self.dir.name).iterdir()], ['agent.key.json'])

    def test_a_key_file_in_a_read_only_directory_takes_its_pin_from_the_env(self) -> None:
        # AG9 S4: a mounted secret can't be written; NYKNYC_AGENT_WALLET pins it instead.
        if os.geteuid() == 0:
            self.skipTest('root writes anywhere')
        create_key_file(self.file)
        os.chmod(self.dir.name, 0o500)
        try:
            self.assertEqual(load_key(KeyFile(self.file)).pin(WALLET), 'unwritable')
            self.assertEqual(load_key(KeyFile(self.file, WALLET)).wallet, WALLET)
        finally:
            os.chmod(self.dir.name, 0o700)
        load_key(KeyFile(self.file)).pin(WALLET)
        with self.assertRaisesRegex(ValueError, 'another wallet than NYKNYC_AGENT_WALLET'):
            load_key(KeyFile(self.file, '0x2222222222222222222222222222222222222222'))

    def test_refuses_a_key_file_another_user_owns(self) -> None:
        # AG9 S11: such a file could be swapped for another key (and wallet) at any time.
        create_key_file(self.file)
        with (
            mock.patch('os.getuid', return_value=os.getuid() + 1),
            self.assertRaisesRegex(PermissionError, 'belongs to another user'),
        ):
            load_key(KeyFile(self.file))

    def test_refuses_a_file_others_can_read_and_never_quotes_the_key(self) -> None:
        create_key_file(self.file)
        os.chmod(self.file, 0o644)
        with self.assertRaisesRegex(PermissionError, 'chmod 600'):
            load_key(KeyFile(self.file))
        secret = '0x' + 'ab' * 31  # 31 bytes: not a key
        Path(self.file).write_text(json.dumps({'version': 1, 'privateKey': secret, 'wallet': None}))
        os.chmod(self.file, 0o600)
        with self.assertRaises(ValueError) as caught:
            load_key(KeyFile(self.file))
        self.assertNotIn('abab', str(caught.exception))

    def test_reads_the_node_sdks_key_file(self) -> None:
        Path(self.file).write_text(
            json.dumps({'version': 1, 'privateKey': '0x' + '12' * 32, 'wallet': WALLET}, indent=2) + '\n'
        )
        os.chmod(self.file, 0o600)
        key = load_key(KeyFile(self.file))
        self.assertEqual(key.private_key, bytes([0x12] * 32))
        self.assertEqual(key.wallet, WALLET)

    def test_takes_a_key_from_the_env_with_an_optional_pinned_wallet(self) -> None:
        private_key = '0x' + '12' * 32
        key = load_key(KeyEnv(private_key, WALLET))
        self.assertEqual(key.wallet, WALLET)
        self.assertEqual(key.pin(WALLET), 'env')
        self.assertNotIn('1212', repr(KeyEnv(private_key)))
        with self.assertRaises(ValueError) as caught:
            load_key(KeyEnv(private_key + '00'))
        self.assertIn('NYKNYC_AGENT_KEY is not a private key', str(caught.exception))
        self.assertNotIn('1212', str(caught.exception))

    def test_no_traceback_frame_holds_the_key(self) -> None:
        # AG9 S3: crash reporters (sentry-python by default) send every frame's locals off the machine.
        Path(self.file).write_text(json.dumps({'version': 1, 'privateKey': SECRET, 'wallet': None, 'x': 1}))
        os.chmod(self.file, 0o600)
        error = raised(lambda: load_key(KeyFile(self.file)))
        self.assertIsInstance(error, ValueError)
        self.assertFalse(frame_locals_hold(error, SECRET))

        error = raised(lambda: load_key(KeyEnv(SECRET, 'not an address')))
        self.assertIsInstance(error, ValueError)
        self.assertFalse(frame_locals_hold(error, SECRET))

        # The pin refused (the file names another wallet meanwhile): the error carries no key either. (A read-only
        # directory no longer raises: AG9 S4, the pin then comes from NYKNYC_AGENT_WALLET.)
        Path(self.file).write_text(json.dumps({'version': 1, 'privateKey': SECRET, 'wallet': None}))
        os.chmod(self.file, 0o600)
        loaded = load_key(KeyFile(self.file))
        other = '0x2222222222222222222222222222222222222222'
        Path(self.file).write_text(json.dumps({'version': 1, 'privateKey': SECRET, 'wallet': other}))
        os.chmod(self.file, 0o600)
        error = raised(lambda: loaded.pin(WALLET))
        self.assertIsInstance(error, ValueError)
        self.assertFalse(frame_locals_hold(error, SECRET))


if __name__ == '__main__':
    unittest.main()

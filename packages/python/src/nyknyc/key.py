"""The agent's key (spec §14.3, E3): made on the agent's machine, kept in a file the developer picks (mode 0600, never
overwritten) or given in an env var. It never leaves this process: no API call, log line or error message carries it.
The file format is @nyknyc/agent's (`{"version": 1, "privateKey": "0x…", "wallet": "0x…" | null}`), so one key file
works with both SDKs and the MCP server. The file also remembers the agent wallet once its owner keys were checked
(owner_check.py), so later opens only compare addresses.
"""

from __future__ import annotations

import errno
import hashlib
import json
import os
import re
import secrets
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from .hexbytes import address, is_address
from .secp256k1 import N

_PRIVATE_KEY = re.compile(r'^0x[0-9a-fA-F]{64}$')


@dataclass(frozen=True)
class KeyFile:
    path: str
    #: NYKNYC_AGENT_WALLET: the pin for a key file in a directory the SDK can't write (a mounted secret, AG9 S4)
    wallet: str | None = None


@dataclass(frozen=True, repr=False)
class KeyEnv:
    private_key: str
    wallet: str | None = None

    def __repr__(self) -> str:
        return 'KeyEnv(<hidden>)'


KeySource = KeyFile | KeyEnv


@dataclass(frozen=True, repr=False)
class LoadedKey:
    private_key: bytes
    #: the wallet checked earlier, or None
    wallet: str | None
    #: remembers the checked wallet ('written' next to the key in the file; 'env': nothing to write; 'unwritable': the
    #: file's directory can't be written, so the caller says to set NYKNYC_AGENT_WALLET)
    pin: Callable[[str], Literal['written', 'env', 'unwritable']] = field(compare=False)

    def __repr__(self) -> str:
        return 'LoadedKey(<hidden>)'

    def __reduce__(self) -> str | tuple[object, ...]:
        raise TypeError('a key cannot be pickled')


def _new_key() -> str:
    while True:
        raw = secrets.token_bytes(32)
        if 0 < int.from_bytes(raw, 'big') < N:
            return '0x' + raw.hex()


def create_key_file(path: str) -> None:
    """A new key file. Refuses an existing file: a key is never overwritten (the money in its wallet would go)."""
    content = {'version': 1, 'privateKey': _new_key(), 'wallet': None}
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise FileExistsError(f'{path} already exists; the SDK never overwrites a key file') from None
    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
        handle.write(json.dumps(content, indent=2) + '\n')


def _parse_key_file(path: str) -> tuple[str, str | None] | None:
    """The key and the pinned wallet, or None for anything that isn't a key file. Never raises: the callers raise
    once this frame is gone, so no traceback a crash reporter captures holds the key in a local (AG9 S3)."""
    try:
        content = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if (
        not isinstance(content, dict)
        or set(content) != {'version', 'privateKey', 'wallet'}
        or content['version'] != 1
        or not isinstance(content['privateKey'], str)
        or _PRIVATE_KEY.fullmatch(content['privateKey']) is None
    ):
        return None
    wallet = content['wallet']
    if wallet is not None:
        if not isinstance(wallet, str) or not is_address(wallet):
            return None
        wallet = address(wallet)
    return content['privateKey'].lower(), wallet


def _read_key_file(path: str) -> tuple[str, str | None]:
    info = os.stat(path)
    if sys.platform != 'win32' and info.st_mode & 0o077:
        raise PermissionError(f'{path} can be read by other users of this machine: run chmod 600 on it')
    # AG9 S11: a key file another user owns could be swapped for their own key (and wallet) at any time.
    if sys.platform != 'win32' and info.st_uid != os.getuid():
        raise PermissionError(f'{path} belongs to another user of this machine: refusing it')
    parsed = _parse_key_file(path)
    # The error never quotes the content: it holds the key.
    if parsed is None:
        raise ValueError(f'{path} is not a NYKNYC agent key file')
    return parsed


def _fingerprint(private_key: str) -> bytes:
    return hashlib.sha256(private_key.encode()).digest()


def _write_pin(path: str, fingerprint: bytes, checked: str) -> str | None:
    """Writes the checked wallet next to the key; the problem in words, or None. Never raises with the key in a local:
    the caller raises once this frame is gone (AG9 S3)."""
    parsed = _parse_key_file(path)
    if parsed is None:
        return f'{path} is not a NYKNYC agent key file'
    latest_key, latest_wallet = parsed
    if _fingerprint(latest_key) != fingerprint:
        return f'{path} changed meanwhile'
    if latest_wallet is not None and latest_wallet != checked:
        return f'{path} already names another wallet'
    # A new file renamed over the old one, so a crash never leaves half a key.
    directory = os.path.dirname(os.path.abspath(path))
    temp = os.path.join(directory, f'.{os.getpid()}.{time.time_ns()}.nyknyc-key')
    try:
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            handle.write(json.dumps({'version': 1, 'privateKey': latest_key, 'wallet': checked}, indent=2) + '\n')
        os.chmod(temp, 0o600)
        os.replace(temp, path)
    except PermissionError:
        return 'unwritable'
    except OSError as error:
        if error.errno == errno.EROFS:
            return 'unwritable'
        return f"couldn't write the checked wallet into {path}: {error.strerror}"
    return None


def _env_wallet(value: str | None) -> str | None:
    if value is None or value == '':
        return None
    if not is_address(value):
        raise ValueError('NYKNYC_AGENT_WALLET is not an address')
    return address(value)


def load_key(source: KeySource) -> LoadedKey:
    if isinstance(source, KeyFile):
        path = source.path
        from_env = _env_wallet(source.wallet)
        private_key, wallet = _read_key_file(path)
        if wallet is not None and from_env is not None and wallet != from_env:
            raise ValueError(f'{path} names another wallet than NYKNYC_AGENT_WALLET')
        wallet = wallet or from_env
        # The pin compares a fingerprint: the key itself is not kept in the closure (a frame local when it raises).
        fingerprint = _fingerprint(private_key)

        def pin(checked: str) -> Literal['written', 'env', 'unwritable']:
            problem = _write_pin(path, fingerprint, checked)
            if problem is None:
                return 'written'
            if problem == 'unwritable':
                return 'unwritable'
            if problem.startswith("couldn't write"):
                raise OSError(problem)
            raise ValueError(problem)

        return LoadedKey(bytes.fromhex(private_key[2:]), wallet, pin)

    pinned = _env_wallet(source.wallet)
    private_key_bytes = _env_key(source.private_key)
    if private_key_bytes is None:
        raise ValueError('NYKNYC_AGENT_KEY is not a private key (0x + 64 hex characters)')
    return LoadedKey(private_key_bytes, pinned, lambda _: 'env')


def _env_key(value: object) -> bytes | None:
    raw = value.strip() if isinstance(value, str) else ''
    return bytes.fromhex(raw[2:]) if _PRIVATE_KEY.fullmatch(raw) is not None else None

"""The agent's side of NYKNYC's API (`/api/agent/…`, spec §14.3), like @nyknyc/agent's api.ts. Every answer is checked
field by field here; nothing from the API is trusted with the wallet: the SDK checks the wallet view itself
(owner_check.py), builds every op itself and uses only gas + paymaster fields of a quote (T1). The API key goes only
into the Authorization header, never into a URL, a log line or an error message.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, TypeVar

from .hexbytes import address, from_hex
from .kernel import EcdsaGuardian, Guardian, PasskeyGuardian, uuid_to_int
from .refusals import ApiRefusal

#: (method, url, headers, body) → (status, body bytes); tests and the e2e pass their own
Fetch = Callable[[str, str, Mapping[str, str], bytes | None], tuple[int, bytes]]

_API_KEY = re.compile(r'^nyk_test_[A-Za-z0-9_-]{43}$')
_HASH = re.compile(r'^0x[0-9a-fA-F]{64}$')
_MICROS = re.compile(r'^[0-9]{1,30}$')
_ERROR = re.compile(r'^[a-z0-9_]{1,64}$')
_R = TypeVar('_R')


class _Refuse(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        raise _Refuse('redirect')


def urllib_fetch(method: str, url: str, headers: Mapping[str, str], body: bytes | None) -> tuple[int, bytes]:
    """The default `Fetch`: urllib, redirects refused (a redirect could carry the key elsewhere), 60 s timeout."""
    opener = urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(url, data=body, headers=dict(headers), method=method)  # noqa: S310
    try:
        with opener.open(request, timeout=60) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


# --- answers ---


def _obj(value: object, what: str) -> Mapping[str, object]:
    if not isinstance(value, Mapping):
        raise ValueError(what)
    return value


def _str(value: object, what: str) -> str:
    if not isinstance(value, str):
        raise ValueError(what)
    return value


def _hash(value: object, what: str) -> str:
    if not isinstance(value, str) or _HASH.fullmatch(value) is None:
        raise ValueError(what)
    return value.lower()


def _micros(value: object, what: str) -> int:
    if not isinstance(value, str) or _MICROS.fullmatch(value) is None:
        raise ValueError(what)
    return int(value)


def _int(value: object, what: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(what)
    return value


@dataclass(frozen=True)
class Agent:
    id: str
    name: str
    status: Literal['active', 'paused', 'revoked']
    daily_limit_micros: int
    #: AG9: False until the owner turned the agent on with their key (None: an older API didn't say)
    turned_on: bool | None = None


def _agent(raw: object) -> Agent:
    data = _obj(raw, 'agent')
    agent_id = _str(data.get('id'), 'agent.id')
    uuid_to_int(agent_id)
    status = data.get('status')
    if status not in ('active', 'paused', 'revoked'):
        raise ValueError('agent.status')
    turned_on = data.get('turnedOn')
    if turned_on is not None and not isinstance(turned_on, bool):
        raise ValueError('agent.turnedOn')
    return Agent(
        agent_id,
        _str(data.get('name'), 'agent.name'),
        status,
        _micros(data.get('dailyLimitMicros'), 'limit'),
        turned_on,
    )


def _owner_key(raw: object) -> Guardian:
    data = _obj(raw, 'ownerKeys[]')
    if data.get('type') == 'ecdsa':
        return EcdsaGuardian(address(data.get('address'), 'an owner key'))
    if data.get('type') == 'passkey':
        return PasskeyGuardian(
            int(_hash(data.get('x'), 'x'), 16),
            int(_hash(data.get('y'), 'y'), 16),
            bytes.fromhex(_hash(data.get('authenticatorIdHash'), 'authenticatorIdHash')[2:]),
        )
    raise ValueError('ownerKeys[].type')


@dataclass(frozen=True)
class WalletView:
    agent: Agent
    signer: str
    address: str
    salt: bytes
    factory: str
    factory_data: bytes
    owner_wallet: str
    owner_salt: bytes
    owner_keys: tuple[Guardian, ...]
    deployed_on: tuple[int, ...]


def _wallet_view(raw: object) -> WalletView:
    data = _obj(raw, 'wallet')
    keys = data.get('ownerKeys')
    deployed_on = data.get('deployedOn')
    if not isinstance(keys, list) or not keys or not isinstance(deployed_on, list):
        raise ValueError('ownerKeys')
    return WalletView(
        agent=_agent(data.get('agent')),
        signer=address(data.get('signer'), 'signer'),
        address=address(data.get('address'), 'address'),
        salt=bytes.fromhex(_hash(data.get('salt'), 'salt')[2:]),
        factory=address(data.get('factory'), 'factory'),
        factory_data=from_hex(data.get('factoryData'), 'factoryData'),
        owner_wallet=address(data.get('ownerWallet'), 'ownerWallet'),
        owner_salt=bytes.fromhex(_hash(data.get('ownerSalt'), 'ownerSalt')[2:]),
        owner_keys=tuple(_owner_key(k) for k in keys),
        deployed_on=tuple(_int(c, 'deployedOn[]') for c in deployed_on),
    )


@dataclass(frozen=True)
class QuoteAnswer:
    #: only gas + paymaster fields: `apply_gas_quote` checks them again and copies nothing else
    quote: object
    user_op_hash: str
    payer: Literal['sponsor', 'user']
    max_micros: int


@dataclass(frozen=True)
class OpStatus:
    status: Literal['pending', 'included']
    success: bool = False
    transaction_hash: str | None = None


class AgentApi:
    """`base_url` = the site, e.g. https://new.nyknyc.app (the API lives under /api)."""

    def __init__(self, base_url: str, api_key: str, fetch: Fetch) -> None:
        parsed = urllib.parse.urlsplit(base_url)
        if parsed.scheme not in ('https', 'http') or parsed.hostname is None:
            raise ValueError('NYKNYC_API_URL is not a URL')
        if parsed.scheme != 'https' and parsed.hostname not in ('127.0.0.1', 'localhost'):
            raise ValueError('the NYKNYC API URL must be https (http only for localhost)')
        if not isinstance(api_key, str) or _API_KEY.fullmatch(api_key) is None:
            raise ValueError('NYKNYC_API_KEY is not a NYKNYC agent key (it starts with nyk_test_)')
        self._origin = f'{parsed.scheme}://{parsed.netloc}'
        self._root = f'{self._origin}/api/agent/'
        self._headers = {'authorization': f'Bearer {api_key}'}
        self._fetch = fetch

    def __repr__(self) -> str:
        return f'AgentApi({self._origin})'

    def __reduce__(self) -> str | tuple[object, ...]:
        raise TypeError('the API client holds the API key: it cannot be pickled')

    def _call(self, method: str, path: str, body: object = None) -> object:
        headers = dict(self._headers)
        data = None
        if body is not None:
            headers['content-type'] = 'application/json'
            data = json.dumps(body).encode()
        try:
            status, raw = self._fetch(method, self._root + path, headers, data)
        except Exception:  # noqa: BLE001 (any transport failure: its text could hold the URL or headers)
            raise ConnectionError(f"couldn't reach the NYKNYC API at {self._origin}") from None
        try:
            answer: object = json.loads(raw)
        except ValueError:
            answer = None
        if not 200 <= status < 300:
            code = answer.get('error') if isinstance(answer, Mapping) else None
            raise ApiRefusal(status, code if isinstance(code, str) and _ERROR.fullmatch(code) else 'unknown')
        return answer

    def _parsed(self, method: str, path: str, parse: Callable[[object], _R], body: object = None) -> _R:
        answer = self._call(method, path, body)
        try:
            return parse(answer)
        except (ValueError, TypeError, KeyError):
            where = path.split('?', maxsplit=1)[0]
            raise ValueError(f"the NYKNYC API gave an answer the SDK can't read ({where})") from None

    def me(self) -> tuple[Agent, bool]:
        def parse(raw: object) -> tuple[Agent, bool]:
            data = _obj(raw, 'me')
            registered = data.get('registered')
            if not isinstance(registered, bool):
                raise ValueError('registered')
            return _agent(data.get('agent')), registered

        return self._parsed('GET', 'me', parse)

    def register(self, signer: str, proof: str) -> WalletView:
        return self._parsed('POST', 'register', _wallet_view, {'signer': signer, 'proof': proof})

    def wallet(self) -> WalletView | None:
        """The wallet view, or None before the agent registered its key (404 not_registered)."""
        try:
            return self._parsed('GET', 'wallet', _wallet_view)
        except ApiRefusal as refusal:
            if refusal.code == 'not_registered':
                return None
            raise

    def quote(self, chain_id: int, user_op: Mapping[str, str], app_id: str | None = None) -> QuoteAnswer:
        def parse(raw: object) -> QuoteAnswer:
            data = _obj(raw, 'quote')
            payer = data.get('payer')
            if payer not in ('sponsor', 'user'):
                raise ValueError('payer')
            _str(data.get('validUntil'), 'validUntil')
            return QuoteAnswer(
                data.get('quote'),
                _hash(data.get('userOpHash'), 'userOpHash'),
                payer,
                _micros(data.get('maxMicros'), 'maxMicros'),
            )

        body: dict[str, object] = {'chainId': chain_id, 'userOp': dict(user_op)}
        if app_id is not None:
            body['appId'] = app_id
        return self._parsed('POST', 'quote', parse, body)

    def send(self, chain_id: int, user_op: Mapping[str, str]) -> str:
        return self._parsed(
            'POST',
            'send',
            lambda raw: _hash(_obj(raw, 'send').get('userOpHash'), 'userOpHash'),
            {'chainId': chain_id, 'userOp': dict(user_op)},
        )

    def op(self, chain_id: int, user_op_hash: str) -> OpStatus:
        def parse(raw: object) -> OpStatus:
            data = _obj(raw, 'op')
            if data.get('status') == 'pending':
                return OpStatus('pending')
            if data.get('status') == 'included':
                success = data.get('success')
                if not isinstance(success, bool):
                    raise ValueError('success')
                return OpStatus('included', success, _hash(data.get('transactionHash'), 'transactionHash'))
            raise ValueError('status')

        return self._parsed('GET', f'ops/{_hash(user_op_hash, "op hash")}?chainId={int(chain_id)}', parse)

    def activity(self) -> dict[str, list[dict[str, object]]]:
        """`{'items': [...], 'messages': [...]}`: the wallet's sent ops and signed-message reports, newest first."""

        def parse(raw: object) -> dict[str, list[dict[str, object]]]:
            data = _obj(raw, 'activity')
            items, messages = data.get('items'), data.get('messages')
            if not isinstance(items, list) or not isinstance(messages, list):
                raise ValueError('activity')
            parsed_items = []
            for item in items:
                row = _obj(item, 'item')
                tx = row.get('transactionHash')
                charged = row.get('chargedMicros')
                parsed_items.append(
                    {
                        'chainId': _int(row.get('chainId'), 'chainId'),
                        'userOpHash': _hash(row.get('userOpHash'), 'userOpHash'),
                        'status': _str(row.get('status'), 'status'),
                        'transactionHash': None if tx is None else _hash(tx, 'transactionHash'),
                        'chargedMicros': None if charged is None else _micros(charged, 'chargedMicros'),
                        'createdAt': _str(row.get('createdAt'), 'createdAt'),
                    }
                )
            parsed_messages = []
            for message in messages:
                row = _obj(message, 'message')
                parsed_messages.append(
                    {
                        'chainId': _int(row.get('chainId'), 'chainId'),
                        'kind': _str(row.get('kind'), 'kind'),
                        'summary': _str(row.get('summary'), 'summary'),
                        'createdAt': _str(row.get('createdAt'), 'createdAt'),
                    }
                )
            return {'items': parsed_items, 'messages': parsed_messages}

        return self._parsed('GET', 'activity', parse)

    def report_message(self, report: Mapping[str, object]) -> None:
        def parse(raw: object) -> None:
            if _obj(raw, 'messages').get('ok') is not True:
                raise ValueError('ok')

        self._parsed('POST', 'messages', parse, dict(report))

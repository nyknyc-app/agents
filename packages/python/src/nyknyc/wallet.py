"""`nyknyc`: an AI agent's or program's own NYKNYC wallet (spec §14.3, AO1 = A), the Python twin of @nyknyc/agent.

The agent's key is made and kept on this machine (key.py, E3); the wallet's signers are that key and the owner's keys,
so the owner can always take the money back or remove the agent with their own Face ID. Network fees come from the
owner's NYKNYC gas balance within the agent's daily limit (AO2); the agent never holds ETH for gas.

E1 (spec §14.1): the key signs only through signer.py (userOp hashes and Kernel's wrapped 1271 hashes it computes,
and its own registration). The wallet object never exposes the key or a method that signs a given hash. Every action
is logged in plain words (`log`, stderr by default: stdout may be a protocol).
"""

from __future__ import annotations

import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from .abi import encode_function_call
from .api import AgentApi, Fetch, urllib_fetch
from .chains import AGENT_CHAINS, AgentChain, ChainRef, agent_chain
from .hexbytes import address, same_address, to_hex
from .kernel import Call, EcdsaGuardian, Guardian, WalletDeployment
from .key import KeyFile, KeySource, create_key_file, load_key
from .messages import (
    PersonalMessage,
    TypedMessage,
    assert_message_allowed,
    assert_typed_data_allowed,
    message_hash,
    message_report,
    one_line,
    typed_data_report,
)
from .op import OpDeps, OpResult, send_calls
from .owner_check import agent_deployment, check_owner_keys
from .refusals import ApiRefusal, agent_recipient_refusal
from .rpc import Chain, http_transport, read_wallet_on_chain
from .signer import EcdsaSigner, ecdsa_signer
from .tokens import (
    Balance,
    Token,
    format_amount,
    native_token,
    parse_amount,
    read_balances,
    resolve_token,
    transfer_call,
)

#: The testnet site (AO4: agents run on testnets until V14).
DEFAULT_API_URL = 'https://new.nyknyc.app'


def _stderr(line: str) -> None:
    print(f'[nyknyc] {line}', file=sys.stderr, flush=True)


@dataclass(frozen=True, repr=False)
class AgentOptions:
    #: the agent's API key (nyk_test_…), made by the owner in the NYKNYC app; lets it use the API, can't move money
    api_key: str
    #: the owner's NYKNYC wallet address, as their app shows it; the SDK checks the agent wallet against it
    owner_wallet: str
    key: KeySource
    #: the NYKNYC site; default the testnet site https://new.nyknyc.app
    api_url: str = DEFAULT_API_URL
    #: RPC URL per chain id; default each network's public RPC
    rpc_urls: Mapping[int, str] = field(default_factory=dict)
    #: when set, `send` and `call` go only to these addresses (stops a tricked agent; the balance is the real limit)
    allowed_recipients: Sequence[str] = ()
    #: every action in plain words; default one line to stderr
    log: Callable[[str], None] = _stderr
    fetch: Fetch = urllib_fetch
    #: a JSON-RPC reader per network instead of `rpc_urls` (tests, the e2e's anvil fork)
    reader: Callable[[AgentChain], Chain] | None = None
    #: how long `send` / `call` wait for the op to land, and how often they ask (seconds)
    wait_timeout_s: float = 120.0
    wait_poll_s: float = 2.0

    def __repr__(self) -> str:
        return f'AgentOptions(owner_wallet={self.owner_wallet!r}, api_url={self.api_url!r})'


@dataclass(frozen=True)
class Signer:
    kind: Literal['agent', 'owner passkey', 'owner key']
    #: an address, or a passkey's authenticator id hash
    id: str


def _usd(micros: int) -> str:
    return f'${micros / 1e6:.4f}'


def create_wallet(options: AgentOptions) -> AgentWallet:
    """Makes a new key file (mode 0600; refuses an existing one), registers the key with NYKNYC and opens the wallet."""
    if not isinstance(options.key, KeyFile):
        raise ValueError('create_wallet makes a key file: pass key=KeyFile(path)')
    create_key_file(options.key.path)
    options.log(f"Made a new agent key in {options.key.path} (keep it secret: it can move the wallet's money)")
    return open_wallet(options)


def _readers(rpc_urls: Mapping[int, str]) -> Callable[[AgentChain], Chain]:
    made: dict[int, Chain] = {}

    def reader(chain: AgentChain) -> Chain:
        if chain.chain_id not in made:
            made[chain.chain_id] = Chain(
                chain.name, http_transport(rpc_urls.get(chain.chain_id, chain.default_rpc), chain.name)
            )
        return made[chain.chain_id]

    return reader


def open_wallet(options: AgentOptions) -> AgentWallet:
    """Opens the agent's wallet: registers the key on first use, checks the wallet (owner_check.py), pins it."""
    log = options.log
    try:
        owner_wallet = address(options.owner_wallet)
    except ValueError:
        raise ValueError("NYKNYC_OWNER_WALLET is not an address (copy it from the owner's NYKNYC app)") from None
    allowed = [address(value, f'allowed recipient {str(value)[:42]}') for value in options.allowed_recipients]
    api = AgentApi(options.api_url, options.api_key, options.fetch)
    key = load_key(options.key)
    signer = ecdsa_signer(key.private_key)
    reader = options.reader or _readers(options.rpc_urls)

    view = api.wallet()
    if view is None:
        # First use of this API key: register the key with its NyknycSigner proof for this agent (E1 case 3).
        agent, _ = api.me()
        view = api.register(signer.address, to_hex(signer.sign_registration('agent signer', agent.id)))
        log(f'Registered this agent\'s key {signer.address} with NYKNYC as agent "{one_line(agent.name, 60)}"')
    deployment = agent_deployment(view, signer.address)
    check = check_owner_keys(view, owner_wallet, key.wallet, AGENT_CHAINS, reader)
    if check.kind != 'pinned':
        how = (
            f"the owner wallet's keys on {check.chain.name}"
            if check.kind == 'on-chain' and check.chain is not None
            else "the owner wallet's original keys"
        )
        log(
            f"Agent wallet {deployment.address}: signers = this agent's key {signer.address} + "
            f'{len(view.owner_keys)} key(s) of the owner wallet {owner_wallet} (checked against {how})'
        )
        pinned = key.pin(deployment.address)
        if pinned == 'env':
            log(f'Set NYKNYC_AGENT_WALLET={deployment.address} so later runs only compare this address')
        if pinned == 'unwritable':
            log(
                "Couldn't write the checked wallet into the key file (its directory is read-only): "
                f'set NYKNYC_AGENT_WALLET={deployment.address} so later runs only compare this address'
            )
    if view.agent.status == 'paused':
        log('The owner paused this agent: it can read, but nothing can be sent until they resume it')
    if view.agent.turned_on is False:
        log(
            'Waiting for the owner to turn this agent on: NYKNYC app → Settings → Agents → '
            f'"{one_line(view.agent.name, 60)}" → Turn on (one Face ID). The app shows the agent key; it must be '
            f'{signer.address}'
        )

    deps = OpDeps(api, signer, deployment, reader, options.wait_timeout_s, options.wait_poll_s)
    return AgentWallet(
        _Inside(api, signer, deployment, reader, deps, tuple(allowed), log),
        deployment.address,
        signer.address,
        owner_wallet,
        view.agent.id,
        view.agent.name,
    )


@dataclass(frozen=True, repr=False)
class _Inside:
    """What the wallet's methods use; holds no key (the signer's closures do)."""

    api: AgentApi
    signer: EcdsaSigner
    deployment: WalletDeployment
    reader: Callable[[AgentChain], Chain]
    deps: OpDeps
    allowed: tuple[str, ...]
    log: Callable[[str], None]

    def __repr__(self) -> str:
        return '<nyknyc internals>'

    def __reduce__(self) -> str | tuple[object, ...]:
        raise TypeError('an agent wallet cannot be pickled')


class AgentWallet:
    """The agent's wallet. Every method names its network (`chain`: "sepolia", "arbitrum-sepolia", "base-sepolia")."""

    __slots__ = ('_inside', 'address', 'agent_id', 'agent_name', 'owner_wallet', 'signer_address')

    _inside: _Inside
    #: the agent wallet's address, the same on every network
    address: str
    #: the address of this agent's key (index 0 in the wallet's list); public, it isn't the key
    signer_address: str
    owner_wallet: str
    agent_id: str
    agent_name: str

    def __init__(  # noqa: PLR0917 (made by open_wallet only)
        self, inside: _Inside, wallet: str, signer_address: str, owner_wallet: str, agent_id: str, agent_name: str
    ) -> None:
        object.__setattr__(self, '_inside', inside)
        object.__setattr__(self, 'address', wallet)
        object.__setattr__(self, 'signer_address', signer_address)
        object.__setattr__(self, 'owner_wallet', owner_wallet)
        object.__setattr__(self, 'agent_id', agent_id)
        object.__setattr__(self, 'agent_name', agent_name)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError('an agent wallet is read-only')

    def __repr__(self) -> str:
        return f'AgentWallet({self.address}, agent {self.agent_name!r})'

    def __reduce__(self) -> str | tuple[object, ...]:
        raise TypeError('an agent wallet cannot be pickled')

    @property
    def chains(self) -> list[str]:
        """The networks the wallet works on (names)."""
        return [chain.name for chain in AGENT_CHAINS]

    def _recipient(self, value: str, what: str) -> str:
        to = address(value, f'{what} {str(value)[:42]}')
        allowed = self._inside.allowed
        if allowed and not any(same_address(a, to) for a in allowed):
            raise ValueError(f"refused: {to} is not in this agent's allowed recipients")
        return to

    def _done(self, result: OpResult, chain: AgentChain, what: str) -> OpResult:
        payer = "the owner's NYKNYC gas balance" if result.payer == 'owner' else 'the dapp'
        fee = f'fee at most {_usd(result.max_fee_micros)}, paid by {payer}'
        if result.success:
            self._inside.log(f'Done on {chain.name}: {what} (transaction {result.transaction_hash}; {fee})')
        else:
            self._inside.log(
                f'FAILED on {chain.name}: {what}. The op was included but its call reverted '
                f'(transaction {result.transaction_hash}; {fee})'
            )
        return result

    def balances(self, *, chain: ChainRef, tokens: Sequence[str] = ()) -> list[Balance]:
        """The coin, the network's stablecoins and `tokens` (ERC-20 addresses), read at one block."""
        net = agent_chain(chain)
        reader = self._inside.reader(net)
        extra: list[Token] = [resolve_token(net, reader, token) for token in tokens]
        return read_balances(net, reader, self.address, extra)

    def send(
        self, *, chain: ChainRef, to: str, amount: str, token: str | None = None, app_id: str | None = None
    ) -> OpResult:
        """Sends `amount` (a decimal string, e.g. "0.01") of the coin (default), "USDC" or an ERC-20 address."""
        net = agent_chain(chain)
        recipient = self._recipient(to, 'recipient')
        resolved = resolve_token(net, self._inside.reader(net), token)
        raw = parse_amount(amount, resolved)
        what = f'send {format_amount(raw, resolved)} {resolved.symbol} to {recipient}'
        self._inside.log(f'Sending on {net.name}: {what}')
        result = send_calls(self._inside.deps, net, [transfer_call(resolved, recipient, raw)], app_id)
        return self._done(result, net, what)

    def call(
        self,
        *,
        chain: ChainRef,
        to: str,
        abi: Sequence[Mapping[str, object]] | str,
        function_name: str,
        args: Sequence[object] = (),
        value: str | None = None,
        app_id: str | None = None,
        allow_permit: bool = False,
    ) -> OpResult:
        """Calls a contract. `abi`: a JSON ABI (list) or one signature like "function approve(address, uint256)";
        `value`: the coin sent with the call, a decimal string (e.g. "0.001"). A token approval to a spender not on the
        allow-list is refused unless `allow_permit=True`; with a list, the call's payee or spender must be on it too."""
        net = agent_chain(chain)
        contract = self._recipient(to, 'contract')
        coin = native_token(net)
        wei = 0 if value is None else parse_amount(value, coin)
        data = encode_function_call(abi, function_name, list(args))
        # AG9 S2: the payee / spender inside the call's own bytes (= wallet-core `agentRecipientRefusal`, vectors).
        refusal = agent_recipient_refusal([Call(contract, wei, data)], self._inside.allowed, allow_permit)
        if refusal is not None:
            raise ValueError(f'refused: {refusal}')
        extra = '' if wei == 0 else f' with {format_amount(wei, coin)} {coin.symbol}'
        what = f'call {one_line(function_name, 60)} on {contract}{extra}'
        self._inside.log(f'Calling on {net.name}: {what}')
        result = send_calls(self._inside.deps, net, [Call(contract, wei, data)], app_id)
        return self._done(result, net, what)

    def _wallet_list(self, net: AgentChain) -> tuple[bool, list[Guardian]]:
        on_chain = read_wallet_on_chain(self._inside.reader(net), self._inside.deployment)
        return on_chain.deployed, on_chain.guardians

    def _report(self, report: Mapping[str, object] | None) -> None:
        if report is None:
            return
        try:
            self._inside.api.report_message(report)
        except (ApiRefusal, ConnectionError, ValueError) as error:
            self._inside.log(f"(couldn't report the signature to NYKNYC: {error})")

    def sign_message(self, *, chain: ChainRef, message: str | bytes, allow_permit: bool = False) -> str:
        """ERC-1271 (6492 before the wallet is on that network): verifiers check it with the wallet's address.
        `str` is signed as UTF-8 text, `bytes` as raw bytes (EIP-191, as `personal_sign` verifiers expect). Exactly 32
        raw bytes are refused unless `allow_permit=True`: some protocols sign orders that way."""
        net = agent_chain(chain)
        if not isinstance(message, str | bytes):
            raise ValueError('a message is a str (text) or bytes')
        assert_message_allowed(message, allow_permit)
        signed = PersonalMessage(message)
        report = message_report(net, message)
        deployed, guardians = self._wallet_list(net)
        inside = self._inside
        signature = inside.signer.sign_message(inside.deployment, deployed, net.chain_id, signed, guardians)
        inside.log(f'{report["summary"]} on {net.name} (hash {to_hex(message_hash(signed))})')
        self._report(report)
        return to_hex(signature)

    def sign_typed_data(self, *, chain: ChainRef, typed_data: Mapping[str, object], allow_permit: bool = False) -> str:
        """EIP-712 through the wallet (1271 / 6492). Refused: typed data for another network, and a token permission
        (a permit, Permit2, an order…) unless `allow_permit=True`."""
        net = agent_chain(chain)
        assert_typed_data_allowed(typed_data, net, allow_permit)
        signed = TypedMessage(typed_data)
        deployed, guardians = self._wallet_list(net)
        inside = self._inside
        signature = inside.signer.sign_message(inside.deployment, deployed, net.chain_id, signed, guardians)
        report = typed_data_report(net, typed_data)
        primary = typed_data.get('primaryType')
        summary = report['summary'] if report is not None else f'Signed typed data {one_line(str(primary), 60)}'
        inside.log(f'{summary} on {net.name} (hash {to_hex(message_hash(signed))})')
        self._report(report)
        return to_hex(signature)

    def signers(self, *, chain: ChainRef) -> list[Signer]:
        """Who can sign for the wallet on `chain`, read on-chain (the original list where it isn't deployed yet)."""
        _, guardians = self._wallet_list(agent_chain(chain))
        signers = []
        for guardian in guardians:
            if isinstance(guardian, EcdsaGuardian):
                kind: Literal['agent', 'owner key'] = (
                    'agent' if same_address(guardian.address, self.signer_address) else 'owner key'
                )
                signers.append(Signer(kind, guardian.address))
            else:
                signers.append(Signer('owner passkey', to_hex(guardian.authenticator_id_hash)))
        return signers

    def activity(self) -> dict[str, list[dict[str, object]]]:
        """`{'items': [...ops], 'messages': [...reports]}`, newest first, as the owner's app shows them."""
        return self._inside.api.activity()

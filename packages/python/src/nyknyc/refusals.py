"""What an agent may never send, and the API's refusal codes in plain words (both as in @nyknyc/agent).

`agent_call_refusal` refuses the same calls as wallet-core's `agentCallRefusal` (shared vectors): any call to the
wallet itself, to WeightedValidator (key changes), to the backup-words validator or RecoveryAction (recovery), to the
EntryPoint (nonce, deposit), and a Zenland permit path. The SDK refuses before quoting; the API refuses the same
again, never only there.
"""

from __future__ import annotations

from collections.abc import Sequence

from .abi import decode, function_selector, parse_type
from .chains import AgentChain
from .hexbytes import same_address
from .kernel import ENTRY_POINT, RECOVERY_ACTION, WEIGHTED_ECDSA_VALIDATOR, WEIGHTED_VALIDATOR, Call

#: Zenland v2's factory on the testnets (wallet-core zenland.ts) and its permit paths (A4: never a permit).
ZENLAND_FACTORIES = {
    11_155_111: '0x582353Da1C83857618D582aa499aB0c8032C87Fb',
    421_614: '0x582353Da1C83857618D582aa499aB0c8032C87Fb',
    84_532: '0x582353Da1C83857618D582aa499aB0c8032C87Fb',
}
ZENLAND_PERMIT_SELECTORS = (bytes.fromhex('481b9531'), bytes.fromhex('c9c68bd3'))

KEYS_REASON = (
    "an agent never changes its wallet's keys, modules or recovery (spec §14.3); the owner does that in the app"
)


def agent_call_refusal(calls: Sequence[Call], wallet: str, chain: AgentChain) -> str | None:
    """Why an agent may not send these calls, or None if it may."""
    if not calls:
        return 'no calls'
    for call in calls:
        if same_address(call.to, wallet):
            return 'this call changes the wallet itself; NYKNYC never signs it'
        if same_address(call.to, WEIGHTED_VALIDATOR) or same_address(call.to, WEIGHTED_ECDSA_VALIDATOR):
            return KEYS_REASON
        if same_address(call.to, RECOVERY_ACTION):
            return 'this call changes how the wallet can be recovered'
        if same_address(call.to, ENTRY_POINT):
            return "this call changes the wallet's EntryPoint nonce or deposit"
        factory = ZENLAND_FACTORIES.get(chain.chain_id)
        if factory is not None and same_address(call.to, factory) and call.data[:4] in ZENLAND_PERMIT_SELECTORS:
            return 'NYKNYC pays Zenland with an exact approval, never with a permit'
    return None


#: Uniswap's Permit2 (= wallet-core PERMIT2, vectors).
PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3'

# AG9 S2 (= wallet-core `agent-recipients.ts`, vectors): the functions that pay someone or give permission to take
# tokens. Per selector: its name, its types, which argument is the payee / spender, and for approvals which argument
# says how much (an int > 0 or True gives).
_MONEY_FUNCTIONS: tuple[tuple[str, tuple[str, ...], int, int | None], ...] = (
    ('transfer', ('address', 'uint256'), 0, None),
    ('transferFrom', ('address', 'address', 'uint256'), 1, None),
    ('safeTransferFrom', ('address', 'address', 'uint256'), 1, None),
    ('safeTransferFrom', ('address', 'address', 'uint256', 'bytes'), 1, None),
    ('safeTransferFrom', ('address', 'address', 'uint256', 'uint256', 'bytes'), 1, None),
    ('safeBatchTransferFrom', ('address', 'address', 'uint256[]', 'uint256[]', 'bytes'), 1, None),
    ('approve', ('address', 'uint256'), 0, 1),
    ('increaseAllowance', ('address', 'uint256'), 0, 1),
    ('setApprovalForAll', ('address', 'bool'), 0, 1),
    ('approve', ('address', 'address', 'uint160', 'uint48'), 1, 2),
)
_MONEY = {
    function_selector(name, [parse_type(t) for t in types]): (name, types, who, how)
    for name, types, who, how in _MONEY_FUNCTIONS
}


def _read_args(types: tuple[str, ...], data: bytes) -> list[object]:
    """The static head values; each dynamic argument's offset and length checked to lie inside `data`."""
    head = [parse_type('uint256') if t.endswith('[]') else parse_type(t) for t in types]
    values = decode(head, data)
    for i, t in enumerate(types):
        if not t.endswith('[]'):
            continue
        offset = values[i]
        if not isinstance(offset, int) or offset % 32 != 0 or offset + 32 > len(data):
            raise ValueError('an array is out of bounds')
        length = int.from_bytes(data[offset : offset + 32], 'big')
        if offset + 32 + 32 * length > len(data):
            raise ValueError('an array is out of bounds')
    return values


def call_money(call: Call) -> tuple[str, str | None, bool]:
    """('pays', to, _) / ('approves', spender, gives) / ('other', None, _) / ('unreadable', None, _)."""
    found = _MONEY.get(call.data[:4]) if len(call.data) >= 4 else None
    if found is None:
        return ('other', None, False)
    name, types, who, how = found
    if len(types) == 4 and name == 'approve' and not same_address(call.to, PERMIT2):
        return ('other', None, False)
    try:
        args = _read_args(types, call.data[4:])
    except ValueError:
        return ('unreadable', None, False)
    target = args[who]
    if not isinstance(target, str):
        return ('unreadable', None, False)
    if how is None:
        return ('pays', target, False)
    amount = args[how]
    gives = amount is True or (isinstance(amount, int) and not isinstance(amount, bool) and amount > 0)
    return ('approves', target, gives)


def agent_recipient_refusal(calls: Sequence[Call], allowed: Sequence[str], allow_permit: bool) -> str | None:
    """Why the agent may not make these calls under its allow-list and approval switch, or None (AG9 S2)."""

    def listed(value: str) -> bool:
        return any(same_address(a, value) for a in allowed)

    for call in calls:
        if allowed and not listed(call.to):
            return f"{call.to} is not in this agent's allowed recipients"
        kind, who, gives = call_money(call)
        if kind == 'unreadable':
            return f"this call to {call.to} looks like a transfer or an approval but its data doesn't decode"
        if kind == 'pays' and who is not None and allowed and not listed(who):
            return f"this call pays {who}, which is not in this agent's allowed recipients"
        if kind == 'approves' and who is not None and gives and not listed(who):
            if allowed:
                return (
                    f"this call lets {who} take the wallet's tokens, and it is not in this agent's allowed recipients"
                )
            if not allow_permit:
                return (
                    f"this call lets {who} take the wallet's tokens (an approval); "
                    'pass allow_permit=True only if the agent really means to give it'
                )
    return None


_TEXT = {
    'bad_api_key': (
        'NYKNYC refused the API key: it is wrong, or the owner revoked this agent. Make a new agent in the NYKNYC app.'
    ),
    'not_registered': "this agent hasn't registered its key yet (create_wallet does that)",
    'already_registered': (
        'this agent already has a key and a wallet; one wallet per agent: '
        'make a new agent in the NYKNYC app for a new key'
    ),
    'bad_proof': "the key's registration signature didn't check out",
    'signer_in_use': 'this key is already a signer of another NYKNYC wallet; use a new key',
    'owner_has_no_wallet': 'the owner has no NYKNYC wallet yet: open the NYKNYC app and make one first',
    'too_many_owner_keys': "the owner's wallet has too many keys for an agent wallet (at most 9)",
    'chain_unavailable': "NYKNYC couldn't read a network just now; try again in a minute",
    'agent_paused': 'the owner paused this agent in the NYKNYC app: nothing can be sent until they resume it',
    'agent_not_approved': (
        "the owner hasn't turned this agent on yet: in the NYKNYC app, Settings → Agents → this agent → Turn on, "
        "with one Face ID (again after raising its daily limit); the app shows this agent's key address to compare"
    ),
    'agent_revoked': 'the owner revoked this agent in the NYKNYC app',
    'agent_call_refused': (
        "NYKNYC refuses this call for an agent: it would change the wallet's keys, modules or recovery"
    ),
    'bad_factory': "the op's deploy data isn't this agent wallet's",
    'not_your_wallet': "this op isn't from the agent's own wallet",
    'agent_daily_limit': (
        "the network fee would pass this agent's daily fee limit (the owner sets it in the NYKNYC app); "
        'it resets at 00:00 UTC'
    ),
    'insufficient_balance': (
        "the owner's NYKNYC gas balance can't pay this network fee (agents use the paid balance only, never welcome "
        'credit)'
    ),
    'too_many_quotes': 'too many fee quotes this hour (60 per agent); wait and try again',
    'too_many_open_quotes': 'too many unsent fee quotes (10 per agent); wait a few minutes',
    'too_many_messages': 'too many message reports this hour (120 per agent)',
    'bundler_rejected': 'the network refused this op when simulating it (a call in it would fail)',
    'bundler_unavailable': "NYKNYC's bundler didn't answer; try again in a minute",
    'paymaster_unavailable': "NYKNYC can't pay network fees on this deployment right now",
    'price_unavailable': "NYKNYC couldn't read the ETH price just now; try again in a minute",
    'unsupported_chain': "NYKNYC doesn't serve this network",
    'no_quote': 'this op was never quoted, or its quote ran out; quote it again',
    'quote_settled': 'this op was already sent',
    'too_many_reads': 'too many wallet or status reads this minute (120 per agent); wait a minute',
    'quote_taken': 'this exact op was already quoted for the owner; build it again (a new nonce)',
    'bad_signature': "the wallet refused this op's signature",
    'not_found': 'no such op for this agent',
}

#: Every code with plain words; docs/agents/python.md and guide.md list exactly these (tests/test_docs.py).
REFUSAL_CODES = tuple(_TEXT)


def refusal_text(code: str, status: int) -> str:
    text = _TEXT.get(code)
    if text is not None:
        return f'{text} ({code})'
    return f'the NYKNYC API refused ({status} {code})'


class ApiRefusal(Exception):
    """The API said no: `code` is its error code (`agent_paused`, `agent_daily_limit`, …), the message plain words."""

    def __init__(self, status: int, code: str) -> None:
        super().__init__(refusal_text(code, status))
        self.code = code
        self.status = status

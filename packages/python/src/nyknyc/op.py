"""One userOp from the agent's wallet (spec §14.3 "T1 for agents"), like @nyknyc/agent's op.ts: the SDK builds the
callData itself, refuses what an agent may never send (`agent_call_refusal`), asks the API only for gas + paymaster
fields, computes the userOp hash itself and refuses a quote whose hash differs (the API's paymaster signature would
then be for another op), signs it with the agent key at the key's index in the list read on-chain (E1), sends it and
waits for its receipt.

AG9 S11b: "included" from the API is only a hint. The op counts as landed once the SDK's own RPC shows the EntryPoint's
`UserOperationEvent` for exactly this hash in the transaction the API named (`user_op_success`), and success is that
event's, never the API's. A named transaction without it is a lie: refused.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from .api import AgentApi
from .chains import AgentChain
from .hexbytes import to_hex
from .kernel import Call, WalletDeployment, same_guardian
from .refusals import agent_call_refusal
from .rpc import Chain, read_nonce, read_wallet_on_chain, user_op_success
from .signer import EcdsaSigner
from .user_op import apply_gas_quote, build_user_op, user_op_hash, user_op_to_json


@dataclass(frozen=True)
class OpResult:
    chain_id: int
    user_op_hash: str
    transaction_hash: str
    #: False: the op was included but its call reverted
    success: bool
    #: who paid the network fee: the owner's gas balance, or a dapp that pays for agents
    payer: Literal['owner', 'dapp']
    #: the most the fee could be (micro-USD); the charge is what the op really used, never more
    max_fee_micros: int


@dataclass(frozen=True)
class OpDeps:
    api: AgentApi
    signer: EcdsaSigner
    deployment: WalletDeployment
    reader: Callable[[AgentChain], Chain]
    timeout_s: float
    poll_s: float
    sleep: Callable[[float], None] = time.sleep
    clock: Callable[[], float] = time.monotonic


def assert_agent_may_call(calls: Sequence[Call], deployment: WalletDeployment, chain: AgentChain) -> None:
    refusal = agent_call_refusal(calls, deployment.address, chain)
    if refusal is not None:
        raise ValueError(f'refused: {refusal}')


def send_calls(deps: OpDeps, chain: AgentChain, calls: Sequence[Call], app_id: str | None = None) -> OpResult:
    assert_agent_may_call(calls, deps.deployment, chain)
    reader = deps.reader(chain)
    on_chain = read_wallet_on_chain(reader, deps.deployment)
    if not any(same_guardian(g, deps.signer.guardian) for g in on_chain.guardians):
        raise ValueError(
            f"the owner removed this agent's key from its wallet on {chain.name}: it can't sign there any more"
        )
    built = build_user_op(
        deps.deployment, on_chain.deployed, read_nonce(reader, deps.deployment.address, on_chain.block), calls
    )
    unsigned = {'sender': built.sender, 'nonce': hex(built.nonce), 'callData': to_hex(built.call_data)}
    if built.factory is not None and built.factory_data is not None:
        unsigned |= {'factory': built.factory, 'factoryData': to_hex(built.factory_data)}
    answer = deps.api.quote(chain.chain_id, unsigned, app_id)
    # Only gas and paymaster fields are copied (T1); the hash is ours.
    quoted = apply_gas_quote(built, answer.quote)
    digest = to_hex(user_op_hash(quoted, chain.chain_id))
    if digest != answer.user_op_hash:
        raise ValueError("the NYKNYC API's quote is for a different op than the one built here: not signing it")
    signed = deps.signer.sign_user_op(quoted, chain.chain_id, on_chain.guardians)
    if deps.api.send(chain.chain_id, user_op_to_json(signed)) != digest:
        raise ValueError('the NYKNYC API answered the send with another op hash')

    until = deps.clock() + deps.timeout_s
    while True:
        status = deps.api.op(chain.chain_id, digest)
        named = status.transaction_hash if status.status == 'included' else None
        landed = None if named is None else _read_landed(reader, named, digest, chain)
        if named is not None and landed is not None:
            return OpResult(
                chain.chain_id,
                digest,
                named,
                landed,
                'dapp' if answer.payer == 'sponsor' else 'owner',
                answer.max_micros,
            )
        if deps.clock() >= until:
            if named is None:
                raise TimeoutError(
                    f'sent, but not on {chain.name} after {round(deps.timeout_s)} s yet (op {digest}); '
                    'check activity() before sending again'
                )
            raise TimeoutError(
                f"sent; the NYKNYC API says it landed in transaction {named}, but {chain.name} doesn't show that "
                f'transaction after {round(deps.timeout_s)} s (op {digest}); check activity() before sending again'
            )
        deps.sleep(deps.poll_s)


def _read_landed(reader: Chain, transaction_hash: str, digest: str, chain: AgentChain) -> bool | None:
    """The op's success read from the chain (AG9 S11b): None while the RPC doesn't have the transaction yet (or
    can't be read); raises when the transaction is there but doesn't carry this op."""
    try:
        logs = reader.receipt_logs(transaction_hash)
    except ConnectionError:
        # Not there yet (a lagging RPC), or the RPC failed this time: keep waiting until the timeout.
        return None
    if logs is None:
        return None
    success = user_op_success(logs, digest)
    if success is None:
        raise ValueError(
            f'the NYKNYC API says op {digest} landed in transaction {transaction_hash}, but that transaction on '
            f"{chain.name} doesn't carry it: not trusting the answer. Check activity() and the explorer before "
            'sending again'
        )
    return success

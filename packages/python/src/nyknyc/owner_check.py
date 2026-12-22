""" "Who checks the owner's half" (spec §14.3), like @nyknyc/agent's owner-check.ts. The API puts the owner's keys into
the agent wallet, so a lying API could slip its own key in and later empty the wallet. The SDK accepts the wallet the
API names only after computing it itself: entry 0 is this agent's key, the address is computed here
(`create_agent_wallet`, A3/E2), and entries 1… are the keys of the owner wallet the DEVELOPER named
(NYKNYC_OWNER_WALLET), read here:
  - the owner wallet's list read on-chain on a network where it is deployed (one block per read), or
  - where it is deployed on none of the agent networks, its original list: those keys + the salt the API names give
    exactly NYKNYC_OWNER_WALLET (a CREATE2 address commits to both, so neither can be made up).
The checked wallet is then pinned (key file, or NYKNYC_AGENT_WALLET): later opens compare the address only, because the
owner's list may change after registration (a new device) while the agent wallet keeps the list it was made with.
Unpinned, an on-chain list that still holds every key of the owner half counts too (AG9 S5: the owner added a device
since): each of those keys is one the owner wallet lists now, so the API can't have slipped its own in.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Literal

from .api import WalletView
from .chains import AgentChain
from .hexbytes import same_address
from .kernel import Guardian, WalletDeployment, create_agent_wallet, same_guardian, uuid_to_int, wallet_address
from .rpc import Chain, is_deployed, read_deployed_guardians


@dataclass(frozen=True)
class OwnerCheck:
    kind: Literal['pinned', 'on-chain', 'original']
    chain: AgentChain | None = None


def _same_list(a: Sequence[Guardian], b: Sequence[Guardian]) -> bool:
    return len(a) == len(b) and all(same_guardian(x, y) for x, y in zip(a, b, strict=True))


def _holds_all(keys_now: Sequence[Guardian], half: Sequence[Guardian]) -> bool:
    return len(half) > 0 and all(any(same_guardian(g, key) for g in keys_now) for key in half)


def agent_deployment(view: WalletView, agent_signer: str) -> WalletDeployment:
    """The agent wallet computed here from the view; raises unless the API's address and deploy data are exactly it."""
    if not same_address(view.signer, agent_signer):
        raise ValueError("the NYKNYC API names another key as this agent's signer: refusing the wallet")
    deployment = create_agent_wallet(uuid_to_int(view.agent.id), agent_signer, view.owner_keys)
    if (
        not same_address(deployment.address, view.address)
        or deployment.salt != view.salt
        or not same_address(deployment.factory, view.factory)
        or deployment.factory_data != view.factory_data
    ):
        raise ValueError("the NYKNYC API's agent wallet isn't the one its keys give: refusing it")
    return deployment


def check_owner_keys(
    view: WalletView,
    owner_wallet: str,
    pinned: str | None,
    chains: Sequence[AgentChain],
    reader: Callable[[AgentChain], Chain],
) -> OwnerCheck:
    """Raises unless the owner's half of `view` is `owner_wallet`'s (above), or the wallet was pinned before. A network
    that can't be read refuses (it could be the one where the owner's list changed)."""
    if pinned is not None:
        if not same_address(pinned, view.address):
            raise ValueError(
                f'the NYKNYC API names agent wallet {view.address}, but this key was checked with {pinned}: refusing'
            )
        return OwnerCheck('pinned')
    if not same_address(view.owner_wallet, owner_wallet):
        raise ValueError(
            f'this agent belongs to the NYKNYC wallet {view.owner_wallet}, not NYKNYC_OWNER_WALLET {owner_wallet}: '
            'check the owner wallet you set, or the API key'
        )
    deployed: list[tuple[AgentChain, list[Guardian]]] = []
    for chain in chains:
        try:
            on = reader(chain)
            block = on.block_number()
            if is_deployed(on, owner_wallet, block):
                deployed.append((chain, read_deployed_guardians(on, owner_wallet, block)))
        except (ConnectionError, ValueError):
            raise ConnectionError(f"couldn't read the owner wallet's keys on {chain.name}; try again") from None
    for chain, keys in deployed:
        if _same_list(keys, view.owner_keys):
            return OwnerCheck('on-chain', chain)
    for chain, keys in deployed:
        if _holds_all(keys, view.owner_keys):
            return OwnerCheck('on-chain', chain)
    if not deployed and same_address(wallet_address(view.owner_keys, view.owner_salt), owner_wallet):
        return OwnerCheck('original')
    raise ValueError(
        "the keys NYKNYC put next to the agent's aren't the owner wallet's keys: refusing this wallet (if the owner "
        'changed their keys since this agent registered, pin the wallet you checked with NYKNYC_AGENT_WALLET)'
    )

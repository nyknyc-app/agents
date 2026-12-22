"""The networks an agent wallet works on: wallet-core's testnets only (AO4: agents run on testnets until V14), checked
equal to wallet-core's `CHAINS` by the shared vectors. A network is named by its id or its name ("sepolia",
"arbitrum-sepolia", "base-sepolia", or wallet-core's key "arbitrumSepolia"). The RPC is the developer's
(`NYKNYC_RPC_<NAME>`) or the chain's public default; an RPC URL may hold a provider key, so errors name the network,
never the URL.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Stablecoin:
    symbol: str
    address: str
    decimals: int


@dataclass(frozen=True)
class AgentChain:
    name: str
    chain_id: int
    native_symbol: str
    native_decimals: int
    default_rpc: str
    stablecoins: tuple[Stablecoin, ...]

    @property
    def rpc_env_name(self) -> str:
        """`NYKNYC_RPC_ARBITRUM_SEPOLIA` for Arbitrum Sepolia."""
        return 'NYKNYC_RPC_' + self.name.replace('-', '_').upper()


AGENT_CHAINS: tuple[AgentChain, ...] = (
    AgentChain(
        'sepolia',
        11_155_111,
        'ETH',
        18,
        'https://11155111.rpc.thirdweb.com',
        (Stablecoin('USDC', '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 6),),
    ),
    AgentChain(
        'arbitrum-sepolia',
        421_614,
        'ETH',
        18,
        'https://sepolia-rollup.arbitrum.io/rpc',
        (Stablecoin('USDC', '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', 6),),
    ),
    AgentChain(
        'base-sepolia',
        84_532,
        'ETH',
        18,
        'https://sepolia.base.org',
        (Stablecoin('USDC', '0x036CbD53842c5426634e7929541eC2318f3dCF7e', 6),),
    ),
)

ChainRef = int | str


def agent_chain(ref: ChainRef) -> AgentChain:
    """The network by id or name; anything else (a mainnet included) raises."""
    for chain in AGENT_CHAINS:
        if isinstance(ref, bool):
            break
        camel = chain.name.split('-')[0] + ''.join(word.title() for word in chain.name.split('-')[1:])
        if (isinstance(ref, int) and chain.chain_id == ref) or (
            isinstance(ref, str) and ref.strip() in (chain.name, camel, chain.name.upper())
        ):
            return chain
    names = ', '.join(chain.name for chain in AGENT_CHAINS)
    raise ValueError(f'unknown network {str(ref)[:40]}: agents work on {names} (testnets only for now)')

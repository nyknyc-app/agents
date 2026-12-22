"""NYKNYC agent wallets for Python (AG8): an AI agent's own small wallet, its network fees paid from its owner's NYKNYC
gas balance. Testnets only for now. See CLAUDE.md in packages/python and docs/agents/python.md.

    from nyknyc import open_wallet, options_from_env
    wallet = open_wallet(options_from_env())  # NYKNYC_API_KEY, NYKNYC_OWNER_WALLET, NYKNYC_AGENT_KEY_FILE
    wallet.send(chain='base-sepolia', to='0x…', amount='1.5', token='USDC')
"""

from .chains import AGENT_CHAINS, AgentChain, ChainRef
from .config import options_from_env
from .key import KeyEnv, KeyFile
from .op import OpResult
from .refusals import REFUSAL_CODES, ApiRefusal
from .tokens import Balance
from .wallet import DEFAULT_API_URL, AgentOptions, AgentWallet, Signer, create_wallet, open_wallet

__all__ = [
    'AGENT_CHAINS',
    'DEFAULT_API_URL',
    'REFUSAL_CODES',
    'AgentChain',
    'AgentOptions',
    'AgentWallet',
    'ApiRefusal',
    'Balance',
    'ChainRef',
    'KeyEnv',
    'KeyFile',
    'OpResult',
    'Signer',
    'create_wallet',
    'open_wallet',
    'options_from_env',
]

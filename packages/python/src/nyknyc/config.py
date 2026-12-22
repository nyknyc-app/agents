"""`options_from_env`: the SDK's settings from environment variables (errors name the variable, never its value: the
key and the API key are secrets). The same variables as @nyknyc/agent and the MCP server:
  NYKNYC_API_KEY        the agent's API key (nyk_test_…), from the owner's NYKNYC app
  NYKNYC_OWNER_WALLET   the owner's NYKNYC wallet address (the SDK checks the agent wallet against it)
  NYKNYC_AGENT_KEY_FILE a key file made by create_wallet (preferred), or
  NYKNYC_AGENT_KEY      the agent's private key itself (+ NYKNYC_AGENT_WALLET once checked)
  NYKNYC_API_URL        default https://new.nyknyc.app (the testnet site)
  NYKNYC_RPC_SEPOLIA, NYKNYC_RPC_ARBITRUM_SEPOLIA, NYKNYC_RPC_BASE_SEPOLIA  optional RPC URLs
  NYKNYC_ALLOWED_RECIPIENTS  optional comma-separated addresses `send` / `call` may go to
"""

from __future__ import annotations

import os
import urllib.parse
from collections.abc import Mapping

from .chains import AGENT_CHAINS
from .key import KeyEnv, KeyFile
from .wallet import DEFAULT_API_URL, AgentOptions

#: Every variable options_from_env reads (docs/agents/python.md lists exactly these: tests/test_docs.py).
ENV_NAMES = (
    'NYKNYC_API_KEY',
    'NYKNYC_OWNER_WALLET',
    'NYKNYC_AGENT_KEY_FILE',
    'NYKNYC_AGENT_KEY',
    'NYKNYC_AGENT_WALLET',
    'NYKNYC_API_URL',
    *(chain.rpc_env_name for chain in AGENT_CHAINS),
    'NYKNYC_ALLOWED_RECIPIENTS',
)


def _optional(env: Mapping[str, str], name: str) -> str | None:
    value = env.get(name)
    return None if value is None or value.strip() == '' else value.strip()


def _required(env: Mapping[str, str], name: str) -> str:
    value = _optional(env, name)
    if value is None:
        raise ValueError(f'{name} is missing or not valid')
    return value


def _url(env: Mapping[str, str], name: str) -> str | None:
    value = _optional(env, name)
    if value is None:
        return None
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme not in ('http', 'https') or not parsed.netloc:
        raise ValueError(f'{name} is missing or not valid')
    return value


def options_from_env(env: Mapping[str, str] | None = None) -> AgentOptions:
    source = os.environ if env is None else env
    api_key = _required(source, 'NYKNYC_API_KEY')
    owner_wallet = _required(source, 'NYKNYC_OWNER_WALLET')
    file = _optional(source, 'NYKNYC_AGENT_KEY_FILE')
    private_key = _optional(source, 'NYKNYC_AGENT_KEY')
    if (file is None) == (private_key is None):
        raise ValueError('set exactly one of NYKNYC_AGENT_KEY_FILE and NYKNYC_AGENT_KEY')
    rpc_urls = {}
    for chain in AGENT_CHAINS:
        url = _url(source, chain.rpc_env_name)
        if url is not None:
            rpc_urls[chain.chain_id] = url
    recipients = _optional(source, 'NYKNYC_ALLOWED_RECIPIENTS')
    return AgentOptions(
        api_key=api_key,
        owner_wallet=owner_wallet,
        key=(
            KeyFile(file, _optional(source, 'NYKNYC_AGENT_WALLET'))
            if file is not None
            else KeyEnv(private_key or '', _optional(source, 'NYKNYC_AGENT_WALLET'))
        ),
        api_url=_url(source, 'NYKNYC_API_URL') or DEFAULT_API_URL,
        rpc_urls=rpc_urls,
        allowed_recipients=tuple(v.strip() for v in recipients.split(',')) if recipients else (),
    )

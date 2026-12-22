// The networks an agent wallet works on: wallet-core's testnets only (AO4: agents run on testnets until V14). A network
// is named by its id or its name ("sepolia", "arbitrum-sepolia", "base-sepolia"). Each gets a viem client over the RPC
// the developer gives (NYKNYC_RPC_<NAME>) or the chain's public default; the RPC URL may hold a provider key, so errors
// name the network, never the URL.
import { CHAINS } from '@nyknyc/wallet-core';
import type { ChainConfig } from '@nyknyc/wallet-core';
import { createPublicClient, http } from 'viem';
import type { PublicClient } from 'viem';

/** The networks agents may use now (AO4). */
export const AGENT_CHAINS: readonly ChainConfig[] = CHAINS.filter((chain) => chain.testnet);

/** "arbitrumSepolia" → "arbitrum-sepolia": the name developers and AI assistants type. */
export function chainName(chain: ChainConfig): string {
  return chain.key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** `NYKNYC_RPC_ARBITRUM_SEPOLIA` for Arbitrum Sepolia. */
export function rpcEnvName(chain: ChainConfig): string {
  return `NYKNYC_RPC_${chainName(chain).replace(/-/g, '_').toUpperCase()}`;
}

export type ChainRef = number | string;

export function agentChain(ref: ChainRef): ChainConfig {
  const found = AGENT_CHAINS.find((chain) =>
    typeof ref === 'number'
      ? chain.chain.id === ref
      : chainName(chain) === ref.trim().toLowerCase() || chain.key === ref.trim(),
  );
  if (found === undefined)
    throw new Error(
      `unknown network ${String(ref)}: agents work on ${AGENT_CHAINS.map(chainName).join(', ')} (testnets only for now)`,
    );
  return found;
}

/** One client per agent network; `rpcUrls` by chain id overrides the public default. */
/**
 * AG9 S11: an RPC answers what the SDK signs over (the key list, the nonce): plain http only to this machine. The URL
 * may hold a provider key, so the error names the variable, never the URL.
 */
function assertSafeRpc(url: string, chain: ChainConfig): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${rpcEnvName(chain)} is not a URL`);
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local))
    throw new Error(`${rpcEnvName(chain)} must be https (http only for localhost)`);
}

export function chainClients(
  rpcUrls: ReadonlyMap<number, string>,
): (chain: ChainConfig) => PublicClient {
  const clients = new Map<number, PublicClient>();
  return (chain) => {
    const known = clients.get(chain.chain.id);
    if (known !== undefined) return known;
    const url = rpcUrls.get(chain.chain.id) ?? chain.chain.rpcUrls.default.http[0];
    if (url === undefined)
      throw new Error(`no RPC for ${chainName(chain)}: set ${rpcEnvName(chain)}`);
    assertSafeRpc(url, chain);
    const client = createPublicClient({
      chain: chain.chain,
      transport: http(url, { retryCount: 2 }),
    });
    clients.set(chain.chain.id, client);
    return client;
  };
}

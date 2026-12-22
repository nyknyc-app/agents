// A token as the approval screen shows it: symbol and decimals only for the chain's known stablecoins (chains.ts),
// never from the token contract itself (a fake token can call itself "USDC").
import { isAddressEqual } from 'viem';
import type { Address } from 'viem';
import type { ChainConfig } from './chains.ts';

/** `symbol`/`decimals` are null for tokens NYKNYC doesn't know (show the address). */
export type TokenInfo = {
  readonly address: Address;
  readonly symbol: string | null;
  readonly decimals: number | null;
};

export function tokenInfo(chain: ChainConfig, address: Address): TokenInfo {
  const known = chain.stablecoins.find((t) => isAddressEqual(t.address, address));
  return known === undefined
    ? { address, symbol: null, decimals: null }
    : { address, symbol: known.onChainSymbol, decimals: known.decimals };
}

// Tokens and amounts for `send` and `balances`. Amounts are decimal strings in the token's own units ("0.01" ETH,
// "2.5" USDC), never floats. Stablecoins come from wallet-core's chains.ts by symbol; any other ERC-20 is named by
// address and its decimals are read on-chain (its symbol is untrusted text: cut and cleaned).
import { erc20Abi } from '@nyknyc/wallet-core';
import type { Call, ChainConfig } from '@nyknyc/wallet-core';
import type { Address, PublicClient } from 'viem';
import { encodeFunctionData, formatUnits, getAddress, isAddress, parseUnits } from 'viem';

export type Token = {
  /** null = the network's own coin (ETH). */
  readonly address: Address | null;
  readonly symbol: string;
  readonly decimals: number;
};

export type Balance = Token & {
  /** Decimal string in the token's units. */
  readonly amount: string;
  readonly raw: bigint;
};

const AMOUNT = /^\d{1,40}(\.\d{1,40})?$/;

export function nativeToken(chain: ChainConfig): Token {
  const { symbol, decimals } = chain.chain.nativeCurrency;
  return { address: null, symbol, decimals };
}

function stablecoins(chain: ChainConfig): Token[] {
  return chain.stablecoins.map((coin) => ({
    address: coin.address,
    symbol: coin.symbol,
    decimals: coin.decimals,
  }));
}

/** Printable ASCII letters/digits only, at most 12: a token's own `symbol()` can say anything. */
function cleanSymbol(symbol: string): string {
  const cleaned = symbol.replace(/[^A-Za-z0-9.$_-]/g, '').slice(0, 12);
  return cleaned === '' ? '?' : cleaned;
}

/** `token`: undefined / the native symbol, "USDC" / "USDT" (chains.ts), or an ERC-20 address. */
export async function resolveToken(
  chain: ChainConfig,
  client: PublicClient,
  token: string | undefined,
): Promise<Token> {
  const native = nativeToken(chain);
  if (token === undefined || token.toUpperCase() === native.symbol.toUpperCase()) return native;
  const known = stablecoins(chain).find(
    (coin) =>
      coin.symbol === token.toUpperCase() ||
      (isAddress(token, { strict: false }) && coin.address === getAddress(token)),
  );
  if (known !== undefined) return known;
  if (!isAddress(token, { strict: false }))
    throw new Error(
      `unknown token ${token}: use ${native.symbol}, ${stablecoins(chain)
        .map((coin) => coin.symbol)
        .join(', ')} or a token contract address`,
    );
  const address = getAddress(token);
  try {
    const [decimals, symbol] = await Promise.all([
      client.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
      client.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
    ]);
    return { address, symbol: cleanSymbol(symbol), decimals };
  } catch {
    throw new Error(`${address} doesn't answer like an ERC-20 token`);
  }
}

export function parseAmount(amount: string, token: Token): bigint {
  const trimmed = amount.trim();
  if (!AMOUNT.test(trimmed))
    throw new Error(`amount "${amount}" is not a decimal number like 0.01`);
  const [, fraction = ''] = trimmed.split('.');
  if (fraction.length > token.decimals)
    throw new Error(`${token.symbol} has ${String(token.decimals)} decimals; "${amount}" has more`);
  const raw = parseUnits(trimmed, token.decimals);
  if (raw === 0n) throw new Error('the amount must be more than 0');
  return raw;
}

export function formatAmount(raw: bigint, token: Token): string {
  return formatUnits(raw, token.decimals);
}

/** The call that moves `raw` of `token` to `to`. */
export function transferCall(token: Token, to: Address, raw: bigint): Call {
  if (token.address === null) return { to, value: raw, data: '0x' };
  return {
    to: token.address,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, raw] }),
  };
}

/** The native coin, the chain's stablecoins and `extra` tokens, read at one block. */
export async function readBalances(
  chain: ChainConfig,
  client: PublicClient,
  wallet: Address,
  extra: readonly Token[] = [],
): Promise<Balance[]> {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const tokens = [nativeToken(chain), ...stablecoins(chain), ...extra];
  return Promise.all(
    tokens.map(async (token) => {
      const raw =
        token.address === null
          ? await client.getBalance({ address: wallet, blockNumber })
          : await client.readContract({
              address: token.address,
              abi: erc20Abi,
              functionName: 'balanceOf',
              args: [wallet],
              blockNumber,
            });
      return { ...token, raw, amount: formatAmount(raw, token) };
    }),
  );
}

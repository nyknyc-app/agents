import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ChainConfig } from './chains.ts';
import { CHAINS, chainById, isSupportedChain } from './chains.ts';

describe('chains (spec §8, N11, N13)', () => {
  it('are the 4 launch chains + the testnet launch’s 3 (N21), nothing else (no BNB, N11)', () => {
    expect(CHAINS.filter((c) => !c.testnet).map((c) => c.chain.id)).toEqual([1, 42161, 8453, 137]);
    expect(CHAINS.filter((c) => c.testnet).map((c) => c.chain.id)).toEqual([
      11155111, 421614, 84532,
    ]);
    expect(isSupportedChain(56)).toBe(false);
    expect(() => chainById(56)).toThrow();
  });

  it('Zenland tokens (Z10): USDC everywhere; USDT on Ethereum, Arbitrum, Polygon', () => {
    const symbols = Object.fromEntries(
      CHAINS.map((c) => [c.key, c.stablecoins.map((t) => t.symbol)]),
    );
    expect(symbols).toEqual({
      ethereum: ['USDC', 'USDT'],
      arbitrum: ['USDC', 'USDT'],
      base: ['USDC'],
      polygon: ['USDC', 'USDT'],
      sepolia: ['USDC'],
      arbitrumSepolia: ['USDC'],
      baseSepolia: ['USDC'],
    });
  });

  it('every chain has the P-256 precompile and the owner’s two addresses, the same everywhere (N27.8, 2026-12-22)', () => {
    for (const c of CHAINS) {
      expect(c.p256Precompile).toBe(true);
      expect(c.treasury).toBe('0xf0f2F32612e965498553B0D3e10bC75cedaC676C');
      expect(c.feeRecipient).toBe('0x64E12dBBAD3cC19Dc7194F3191F8f038bec2B498');
      expect(getAddress(c.treasury)).toBe(c.treasury);
      expect(getAddress(c.feeRecipient)).toBe(c.feeRecipient);
    }
  });

  it('a fee recipient is never the top-up treasury (fees would be credited back as balance)', () => {
    const chains: readonly ChainConfig[] = CHAINS;
    for (const c of chains)
      if (c.treasury !== null && c.feeRecipient !== null)
        expect(c.treasury.toLowerCase()).not.toBe(c.feeRecipient.toLowerCase());
  });
});

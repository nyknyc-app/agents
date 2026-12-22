// The chain list (spec §8, N11, N13): the 4 launch chains, and the testnet launch's 3 chains (N21:
// Sepolia, Arbitrum Sepolia, Base Sepolia; served only by the testnet site new.nyknyc.app, never next to mainnets). Adding a chain = one entry here, plus
// a bundler/paymaster account (V6) and a fork test (`just fork-test <chain>`, which also checks the backup-words
// contracts of spec §6.1 are there).
// Token decimals are written here and checked against the chain by `just chains-check` (V0 S2: never assume 6).
import type { Address, Chain } from 'viem';
import {
  mainnet as viemMainnet,
  arbitrum as viemArbitrum,
  base as viemBase,
  polygon as viemPolygon,
  sepolia as viemSepolia,
  arbitrumSepolia as viemArbitrumSepolia,
  baseSepolia as viemBaseSepolia,
} from 'viem/chains';

// Each viem chain object widened to `Chain`: their own types name viem internals a `.d.ts` can't reach (the npm build
// of @nyknyc/agent, AG10b), and nothing needs more than `Chain`.
const mainnet: Chain = viemMainnet;
const arbitrum: Chain = viemArbitrum;
const base: Chain = viemBase;
const polygon: Chain = viemPolygon;
const sepolia: Chain = viemSepolia;
const arbitrumSepolia: Chain = viemArbitrumSepolia;
const baseSepolia: Chain = viemBaseSepolia;

export type Stablecoin = {
  readonly symbol: 'USDC' | 'USDT';
  /** The token's own `symbol()`, for display (e.g. Arbitrum's USDT is "USD₮0"). */
  readonly onChainSymbol: string;
  readonly address: Address;
  readonly decimals: number;
};

export type ChainConfig = {
  readonly key:
    'ethereum' | 'arbitrum' | 'base' | 'polygon' | 'sepolia' | 'arbitrumSepolia' | 'baseSepolia';
  readonly chain: Chain;
  readonly testnet: boolean;
  /**
   * The P-256 precompile at 0x100 answers correctly (checked in V4). Every passkey signature sets
   * `usePrecompiled = true`, so a chain without it cannot be added (its signatures would all fail, AA24).
   */
  readonly p256Precompile: true;
  /** Pimlico's chain name for the API's bundler/paymaster proxy (V6). */
  readonly bundlerName: string;
  /** Zenland tokens (Z10), also accepted for top-ups and the gas fee fallback (spec §9). */
  readonly stablecoins: readonly Stablecoin[];
  /**
   * NYKNYC's treasury: receives top-ups (spec §9.1). The API credits every USDC/USDT transfer from a NYKNYC wallet to
   * this address as balance. null = top-ups off on that chain. The same on every chain (N27.8); moving it is this
   * config change.
   */
  readonly treasury: Address | null;
  /**
   * Receives the USDC/USDT fallback fee (spec §9.2). Must differ from `treasury`: a fee sent to the treasury would be
   * credited back as a top-up (free gas). null = the fallback is off on that chain. The same on
   * every chain (N27.8). Never taken from the API (T1).
   */
  readonly feeRecipient: Address | null;
};

/**
 * N27.8: the same address on every chain, testnets too, one constant per role. No key of theirs is ever on a NYKNYC
 * server.
 */
const TREASURY: Address = '0xf0f2F32612e965498553B0D3e10bC75cedaC676C';
const FEE_RECIPIENT: Address = '0x64E12dBBAD3cC19Dc7194F3191F8f038bec2B498';

export const CHAINS = [
  {
    key: 'ethereum',
    chain: mainnet,
    testnet: false,
    p256Precompile: true,
    bundlerName: 'ethereum',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        decimals: 6,
      },
      {
        symbol: 'USDT',
        onChainSymbol: 'USDT',
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        decimals: 6,
      },
    ],
  },
  {
    key: 'arbitrum',
    chain: arbitrum,
    testnet: false,
    p256Precompile: true,
    bundlerName: 'arbitrum',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
        decimals: 6,
      },
      {
        symbol: 'USDT',
        onChainSymbol: 'USD₮0',
        address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
        decimals: 6,
      },
    ],
  },
  {
    key: 'base',
    chain: base,
    testnet: false,
    p256Precompile: true,
    bundlerName: 'base',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        decimals: 6,
      },
    ],
  },
  {
    key: 'polygon',
    chain: polygon,
    testnet: false,
    p256Precompile: true,
    bundlerName: 'polygon',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
        decimals: 6,
      },
      {
        symbol: 'USDT',
        onChainSymbol: 'USDT0',
        address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
        decimals: 6,
      },
    ],
  },
  {
    key: 'sepolia',
    chain: sepolia,
    testnet: true,
    p256Precompile: true,
    bundlerName: 'sepolia',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
        decimals: 6,
      },
    ],
  },
  {
    key: 'arbitrumSepolia',
    chain: arbitrumSepolia,
    testnet: true,
    p256Precompile: true,
    bundlerName: 'arbitrum-sepolia',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
        decimals: 6,
      },
    ],
  },
  {
    key: 'baseSepolia',
    chain: baseSepolia,
    testnet: true,
    p256Precompile: true,
    bundlerName: 'base-sepolia',
    treasury: TREASURY,
    feeRecipient: FEE_RECIPIENT,
    stablecoins: [
      {
        symbol: 'USDC',
        onChainSymbol: 'USDC',
        address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        decimals: 6,
      },
    ],
  },
] as const satisfies readonly ChainConfig[];

export type ChainKey = (typeof CHAINS)[number]['key'];

export function chainById(chainId: number): ChainConfig {
  const found = CHAINS.find((c) => c.chain.id === chainId);
  if (found === undefined) throw new Error(`chain ${String(chainId)} is not a NYKNYC chain`);
  return found;
}

export function isSupportedChain(chainId: number): boolean {
  return CHAINS.some((c) => c.chain.id === chainId);
}

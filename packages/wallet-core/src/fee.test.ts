import { decodeFunctionData, encodeFunctionData, getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { erc20Abi } from './abis.ts';
import { chainById } from './chains.ts';
import type { ChainConfig } from './chains.ts';
import {
  fallbackFeeOffer,
  feeInToken,
  gasChargeUsdMicros,
  maxChargeUsdMicros,
  maxGasCostWei,
  readFeeTransfer,
  weiToUsdMicros,
  withFeeTransfer,
} from './fee.ts';
import type { UserOp } from './user-op.ts';

const base = chainById(8453);
const usdc = base.stablecoins.find((t) => t.symbol === 'USDC') ?? base.stablecoins[0];
if (usdc === undefined) throw new Error('Base has no USDC in chains.ts');
const op: UserOp = {
  sender: '0x020E64C2AeE92E1af9f8fB0dC626b0f38E2cd4eA',
  nonce: 0n,
  callData: '0x',
  callGasLimit: 100_000n,
  verificationGasLimit: 300_000n,
  preVerificationGas: 50_000n,
  maxFeePerGas: 10_000_000_000n, // 10 gwei
  maxPriorityFeePerGas: 1n,
  paymasterVerificationGasLimit: 40_000n,
  paymasterPostOpGasLimit: 10_000n,
  signature: '0x',
};

describe('gas price and fallback fee (N14, spec §9.2)', () => {
  it('charges gas × 2 while the margin is under $0.50', () => {
    expect(gasChargeUsdMicros(20_000n)).toBe(40_000n); // $0.02 → $0.04
    expect(gasChargeUsdMicros(0n)).toBe(0n);
  });

  it('caps the margin at $0.50', () => {
    expect(gasChargeUsdMicros(3_000_000n)).toBe(3_500_000n); // $3 → $3.50
    expect(gasChargeUsdMicros(500_000n)).toBe(1_000_000n);
  });

  it('converts wei to micro-USD, rounding up', () => {
    expect(weiToUsdMicros(10n ** 18n, 3_000_000_000n)).toBe(3_000_000_000n);
    expect(weiToUsdMicros(1n, 3_000_000_000n)).toBe(1n);
  });

  it('offers the op maximum + the fee transfer’s gas + 10 %, in token units rounded up', () => {
    expect(maxGasCostWei(op)).toBe(500_000n * 10_000_000_000n);
    // 0.005 ETH at $3,000 = $15 → $15.50 with the capped margin.
    expect(maxChargeUsdMicros(op, 3_000_000_000n)).toBe(15_500_000n);
    // 580k gas × 10 gwei = 0.0058 ETH = $17.40 → $17.90 → × 1.1 = $19.69.
    expect(fallbackFeeOffer(op, 3_000_000_000n)).toBe(19_690_000n);
    // A cheap chain: $0.0003 of gas max → $0.0006 → with the transfer allowance and buffer, still above it.
    const cheap = { ...op, maxFeePerGas: 200_000n };
    expect(maxChargeUsdMicros(cheap, 3_000_000_000n)).toBe(600n);
    expect(fallbackFeeOffer(cheap, 3_000_000_000n)).toBe(766n);
    expect(feeInToken(6_601n, usdc).amount).toBe(6_601n);
    const eighteen = { ...usdc, decimals: 18 };
    expect(feeInToken(1n, eighteen).amount).toBe(10n ** 12n);
    expect(() => feeInToken(0n, usdc)).toThrow(/positive/);
  });

  it('reads back only an exact last-call transfer to the fee recipient in a chain stablecoin', () => {
    const fee = feeInToken(6_600n, usdc);
    const other = { to: usdc.address, value: 0n, data: '0x' as const };
    const calls = withFeeTransfer([other], fee, base);
    expect(readFeeTransfer(calls, base)).toEqual(fee);
    // Not last, not this chain's stablecoin, with value, extra bytes, another recipient, another function: null.
    expect(readFeeTransfer([...calls, other], base)).toBeNull();
    expect(readFeeTransfer(calls, chainById(1))).toBeNull();
    const last = calls[1];
    if (last === undefined) throw new Error('no fee call');
    expect(readFeeTransfer([{ ...last, value: 1n }], base)).toBeNull();
    expect(readFeeTransfer([{ ...last, data: `${last.data}00` }], base)).toBeNull();
    const elsewhere = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'transfer',
      args: [getAddress('0x0000000000000000000000000000000000007e57'), 6_600n],
    });
    expect(readFeeTransfer([{ ...last, data: elsewhere }], base)).toBeNull();
    const approve = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: ['0x64E12dBBAD3cC19Dc7194F3191F8f038bec2B498', 6_600n],
    });
    expect(readFeeTransfer([{ ...last, data: approve }], base)).toBeNull();
    expect(readFeeTransfer(calls, { ...base, feeRecipient: null })).toBeNull();
    expect(readFeeTransfer([], base)).toBeNull();
  });

  it('rounds the dollars read back down, so rounding never underpays', () => {
    const eighteen = { ...usdc, decimals: 18 };
    const chain: ChainConfig = { ...base, stablecoins: [eighteen] };
    const calls = withFeeTransfer(
      [],
      { token: eighteen, usdMicros: 1n, amount: 10n ** 12n - 1n },
      chain,
    );
    expect(readFeeTransfer(calls, chain)?.usdMicros).toBe(0n);
  });

  it('sends the fee to the owner’s fee recipient on a launch chain, not the treasury (O16)', () => {
    const fee = { token: usdc, usdMicros: 6_600n, amount: 6_600n };
    const last = withFeeTransfer([], fee, base)[0];
    expect(last && decodeFunctionData({ abi: erc20Abi, data: last.data }).args).toEqual([
      '0x64E12dBBAD3cC19Dc7194F3191F8f038bec2B498',
      6_600n,
    ]);
  });

  it('the fee goes to the chain’s fee recipient from chains.ts, last in the batch', () => {
    const treasury = getAddress('0x0000000000000000000000000000000000007e57');
    const chain: ChainConfig = { ...base, feeRecipient: treasury };
    const fee = { token: usdc, usdMicros: 6_600n, amount: 6_600n };
    const call = { to: treasury, value: 1n, data: '0x' as const };
    const calls = withFeeTransfer([call], fee, chain);
    expect(calls[0]).toEqual(call);
    const last = calls[1];
    expect(last?.to).toBe(usdc.address);
    expect(last && decodeFunctionData({ abi: erc20Abi, data: last.data }).args).toEqual([
      treasury,
      6_600n,
    ]);
  });

  it('is off while the chain has no fee recipient, and refuses tokens of other chains', () => {
    const fee = { token: usdc, usdMicros: 1n, amount: 1n };
    expect(() => withFeeTransfer([], fee, { ...base, feeRecipient: null })).toThrow(
      /fee recipient/,
    );
    const ethereum: ChainConfig = {
      ...chainById(1),
      feeRecipient: getAddress('0x0000000000000000000000000000000000007e57'),
    };
    expect(() => withFeeTransfer([], fee, ethereum)).toThrow(/not a stablecoin/);
  });

  it('never sends the fee to the top-up treasury (the API would credit it back as balance)', () => {
    const fee = { token: usdc, usdMicros: 1n, amount: 1n };
    const same = getAddress('0x0000000000000000000000000000000000007e57');
    expect(() => withFeeTransfer([], fee, { ...base, treasury: same, feeRecipient: same })).toThrow(
      /top-up treasury/,
    );
  });
});

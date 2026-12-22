// Gas price for users and the USDC/USDT fallback fee (N14, spec §9.2).
// - Price = gas + a 100 % margin, the margin capped at $0.50 per transaction (`gasChargeUsdMicros`; the API's ledger
//   uses the same function on the receipt's actual gas).
// - When neither the dapp owner nor the user's gas balance pays, wallet-core appends `transfer(feeRecipient, fee)` in
//   USDC/USDT to the batch. The fee is quoted before signing, shown in the popup and taken with the transaction:
//   the API answers 402 with `fallbackFeeOffer`, the client appends `withFeeTransfer` and quotes again; the API reads
//   it back with `readFeeTransfer` and accepts it only if it covers that op's `maxChargeUsdMicros` (V7 part 13).
// Money is in micro-USD (bigint, 1 USD = 1_000_000). Stablecoins count as $1 (USDC/USDT only, spec §8).
import { decodeFunctionData, encodeFunctionData, isAddressEqual } from 'viem';
import type { Address } from 'viem';
import { erc20Abi } from './abis.ts';
import type { Call } from './calls.ts';
import type { ChainConfig, Stablecoin } from './chains.ts';
import { GAS_MARGIN_CAP_USD_MICROS, GAS_MARGIN_PERCENT } from './invariants.ts';
import type { UserOp } from './user-op.ts';

/** Extra on top of the estimate, so the fallback fee covers the fee transfer itself and small price moves. */
export const FEE_QUOTE_BUFFER_PERCENT = 10n;

const WEI_PER_NATIVE = 10n ** 18n;
const MICROS_PER_USD = 1_000_000n;

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** What the user is charged for `gasCostUsdMicros` of gas: gas + min(gas × 100 %, $0.50). */
export function gasChargeUsdMicros(gasCostUsdMicros: bigint): bigint {
  if (gasCostUsdMicros < 0n) throw new Error('negative gas cost');
  const margin = (gasCostUsdMicros * GAS_MARGIN_PERCENT) / 100n;
  return (
    gasCostUsdMicros + (margin < GAS_MARGIN_CAP_USD_MICROS ? margin : GAS_MARGIN_CAP_USD_MICROS)
  );
}

/** Wei of the chain's native token → micro-USD, rounded up. `nativeUsdMicros` = price of 1 native token. */
export function weiToUsdMicros(wei: bigint, nativeUsdMicros: bigint): bigint {
  return ceilDiv(wei * nativeUsdMicros, WEI_PER_NATIVE);
}

/** The most gas this userOp can cost: every gas limit × maxFeePerGas. */
export function maxGasCostWei(op: UserOp): bigint {
  const gas =
    op.callGasLimit +
    op.verificationGasLimit +
    op.preVerificationGas +
    (op.paymasterVerificationGasLimit ?? 0n) +
    (op.paymasterPostOpGasLimit ?? 0n);
  return gas * op.maxFeePerGas;
}

export type FallbackFee = {
  readonly token: Stablecoin;
  readonly usdMicros: bigint;
  readonly amount: bigint;
};

/** Gas allowed for the fee transfer itself when the API offers a fee for an op quoted without it. */
export const FEE_TRANSFER_GAS = 80_000n;

/** The most NYKNYC charges for this op if it used all its gas: what a gas-balance payer's hold is. */
export function maxChargeUsdMicros(op: UserOp, nativeUsdMicros: bigint): bigint {
  return gasChargeUsdMicros(weiToUsdMicros(maxGasCostWei(op), nativeUsdMicros));
}

/**
 * The fee the API offers (402) for an op quoted WITHOUT its fee transfer: the op's maximum charge with
 * FEE_TRANSFER_GAS more gas, + FEE_QUOTE_BUFFER_PERCENT for the second quote's price and gas moves. The API accepts
 * the op with the transfer appended only if it pays at least that op's own `maxChargeUsdMicros`, so the user pays at
 * most the maximum a gas-balance payer would have held, plus the buffer, and NYKNYC never pays more gas than it took.
 */
export function fallbackFeeOffer(op: UserOp, nativeUsdMicros: bigint): bigint {
  const wei = maxGasCostWei(op) + FEE_TRANSFER_GAS * op.maxFeePerGas;
  return withFeeBuffer(gasChargeUsdMicros(weiToUsdMicros(wei, nativeUsdMicros)));
}

/** `usdMicros` + FEE_QUOTE_BUFFER_PERCENT, rounded up: room for the next quote's price and gas moves. */
export function withFeeBuffer(usdMicros: bigint): bigint {
  return ceilDiv(usdMicros * (100n + FEE_QUOTE_BUFFER_PERCENT), 100n);
}

/** `usdMicros` in `token` units, rounded up (stablecoins count as $1). */
export function feeInToken(usdMicros: bigint, token: Stablecoin): FallbackFee {
  if (usdMicros <= 0n) throw new Error('fee must be positive');
  const amount = ceilDiv(usdMicros * 10n ** BigInt(token.decimals), MICROS_PER_USD);
  return { token, usdMicros, amount };
}

/**
 * The fee transfer at the end of a batch, or null: the LAST call is exactly `transfer(chain.feeRecipient, amount)`
 * on one of the chain's stablecoins, with no value. `usdMicros` is rounded down, so rounding never underpays.
 * The API reads this to accept an op as fee-paid (payer `fee`); the app and popup to show "Fee: X from your USDC".
 */
export function readFeeTransfer(calls: readonly Call[], chain: ChainConfig): FallbackFee | null {
  const last = calls.at(-1);
  const recipient = chain.feeRecipient;
  if (last === undefined || recipient === null || last.value !== 0n) return null;
  const token = chain.stablecoins.find((t) => isAddressEqual(t.address, last.to));
  if (token === undefined) return null;
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc20Abi, data: last.data });
  } catch {
    return null;
  }
  if (decoded.functionName !== 'transfer') return null;
  const [to, amount] = decoded.args;
  // Only the canonical encoding (no trailing bytes), so what is read is exactly what runs.
  const canonical = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'transfer',
    args: [to, amount],
  });
  if (canonical.toLowerCase() !== last.data.toLowerCase()) return null;
  if (!isAddressEqual(to, recipient) || amount <= 0n) return null;
  const usdMicros = (amount * MICROS_PER_USD) / 10n ** BigInt(token.decimals);
  return { token, usdMicros, amount };
}

/**
 * The fee transfer, appended as the LAST call of the batch (if the action reverts, no fee is taken). The recipient is
 * the chain's `feeRecipient` from chains.ts (never the top-up treasury, never an address from the API or the partner).
 */
export function withFeeTransfer(
  calls: readonly Call[],
  fee: FallbackFee,
  chain: ChainConfig,
): Call[] {
  const recipient: Address | null = chain.feeRecipient;
  if (recipient === null)
    throw new Error(`no NYKNYC fee recipient on ${chain.key} yet: the USDC/USDT fallback is off`);
  if (chain.treasury !== null && isAddressEqual(recipient, chain.treasury))
    throw new Error('the fee recipient must not be the top-up treasury');
  if (!chain.stablecoins.some((t) => isAddressEqual(t.address, fee.token.address)))
    throw new Error('fee token is not a stablecoin of this chain');
  if (fee.amount <= 0n) throw new Error('fee must be positive');
  return [
    ...calls,
    {
      to: fee.token.address,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [recipient, fee.amount],
      }),
    },
  ];
}

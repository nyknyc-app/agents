// Building and signing a userOp (spec §2). The popup builds the userOp from the calls it decoded and showed, asks the
// API only for gas values and paymaster data (`gasQuoteSchema`), computes the userOpHash itself and gets ONE passkey
// signature (one Face ID). It never signs a hash it was given (T1): the API can't change callData, sender, nonce or
// factory data, because those fields never come from it.
import { isAddressEqual, zeroAddress } from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import { getUserOperationHash } from 'viem/account-abstraction';
import type { UserOperation } from 'viem/account-abstraction';
import { z } from 'zod';
import { entryPointNonceAbi } from './abis.ts';
import { ENTRY_POINT } from './addresses.ts';
import { encodeExecute } from './calls.ts';
import type { Call } from './calls.ts';
import { encodePasskeySignature } from './passkey-signature.ts';
import type { PasskeyAssertion } from './passkey-signature.ts';
import { STUB_USER_OP_SIGNATURE, validatorSignature } from './signatures.ts';
import type { WalletDeployment } from './wallet.ts';

export type UserOp = UserOperation<'0.7'>;

/** EntryPoint nonce key 0 = Kernel's root validator in default mode (what every NYKNYC userOp uses). */
export const ROOT_NONCE_KEY = 0n;

const uint = z
  .union([z.bigint(), z.string().regex(/^0x[0-9a-fA-F]{1,64}$/)])
  .transform((v) => BigInt(v))
  .pipe(z.bigint().nonnegative());
const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v) => v as Address);
const hex = z
  .string()
  .regex(/^0x([0-9a-fA-F]{2})*$/)
  .transform((v) => v as Hex);

/**
 * What the API may set on a userOp: gas values and the NYKNYC paymaster's data, nothing else. A paymaster is
 * required: at launch every userOp's gas is paid through the gas balance (spec §9), so a quote without one, which
 * would spend the wallet's own ETH on gas, is refused. The zero address counts as none (AG9 S1): EntryPoint v0.7
 * reads 20 zero bytes in `paymasterAndData` as "no paymaster" and takes the prefund from the wallet, so a lying API
 * could price the gas at the wallet's whole ETH balance. Any other paymaster pays from its own EntryPoint deposit
 * (or the op fails validation), never from the wallet.
 */
export const gasQuoteSchema = z.strictObject({
  callGasLimit: uint,
  verificationGasLimit: uint,
  preVerificationGas: uint,
  maxFeePerGas: uint,
  maxPriorityFeePerGas: uint,
  paymaster: address,
  paymasterData: hex,
  paymasterVerificationGasLimit: uint,
  paymasterPostOpGasLimit: uint,
});
export type GasQuote = z.output<typeof gasQuoteSchema>;

/** The wallet as a userOp needs it: its address, and how to deploy it if it isn't on this chain yet. */
export type WalletOnChain = {
  readonly deployment: WalletDeployment;
  readonly deployed: boolean;
};

/** Unsigned userOp with a stub signature, ready for gas estimation. */
export function buildUserOp(args: {
  readonly wallet: WalletOnChain;
  readonly nonce: bigint;
  readonly calls: readonly Call[];
}): UserOp {
  const { deployment, deployed } = args.wallet;
  return {
    sender: deployment.address,
    nonce: args.nonce,
    ...(deployed ? {} : { factory: deployment.factory, factoryData: deployment.factoryData }),
    callData: encodeExecute(args.calls),
    callGasLimit: 0n,
    verificationGasLimit: 0n,
    preVerificationGas: 0n,
    maxFeePerGas: 0n,
    maxPriorityFeePerGas: 0n,
    signature: STUB_USER_OP_SIGNATURE,
  };
}

/** Copies only gas and paymaster fields from an untrusted quote (parsed here) onto the userOp. */
export function applyGasQuote(op: UserOp, quote: unknown): UserOp {
  const q = gasQuoteSchema.parse(quote);
  if (isAddressEqual(q.paymaster, zeroAddress))
    throw new Error('the quote has no paymaster: the wallet would pay the gas itself');
  if (isAddressEqual(q.paymaster, op.sender))
    throw new Error('the wallet cannot be its own paymaster');
  return { ...op, ...q };
}

export function userOpHash(op: UserOp, chainId: number): Hex {
  return getUserOperationHash({
    userOperation: { ...op, signature: '0x' },
    entryPointAddress: ENTRY_POINT,
    entryPointVersion: '0.7',
    chainId,
  });
}

/**
 * Asks the passkey once for the userOp hash it computed itself, and returns the signed userOp.
 * `getAssertion` runs WebAuthn (in the popup: viem `toWebAuthnAccount(...).sign`, rpId app.nyknyc.app).
 */
export async function signUserOp(args: {
  readonly op: UserOp;
  readonly chainId: number;
  /** This passkey's position in the wallet's on-chain guardian list (`guardianIndex(readGuardians(...))`). */
  readonly guardianIndex: number;
  readonly getAssertion: (challenge: Hex) => Promise<PasskeyAssertion>;
}): Promise<UserOp> {
  const hash = userOpHash(args.op, args.chainId);
  const assertion = await args.getAssertion(hash);
  return {
    ...args.op,
    signature: validatorSignature(args.guardianIndex, encodePasskeySignature(assertion, hash)),
  };
}

function hexQuantity(value: bigint): Hex {
  return `0x${value.toString(16)}`;
}

/**
 * The RPC form of a v0.7 userOp (quantities as 0x-hex): what bundlers and paymasters take, what the API's quote
 * returns and what the popup sends to `/api/userops/send`.
 */
export function userOpToJson(op: UserOp): Record<string, string> {
  const json: Record<string, string> = {
    sender: op.sender,
    nonce: hexQuantity(op.nonce),
    callData: op.callData,
    callGasLimit: hexQuantity(op.callGasLimit),
    verificationGasLimit: hexQuantity(op.verificationGasLimit),
    preVerificationGas: hexQuantity(op.preVerificationGas),
    maxFeePerGas: hexQuantity(op.maxFeePerGas),
    maxPriorityFeePerGas: hexQuantity(op.maxPriorityFeePerGas),
    signature: op.signature,
  };
  if (op.factory !== undefined) json['factory'] = op.factory;
  if (op.factoryData !== undefined) json['factoryData'] = op.factoryData;
  if (op.paymaster !== undefined) json['paymaster'] = op.paymaster;
  if (op.paymasterData !== undefined) json['paymasterData'] = op.paymasterData;
  if (op.paymasterVerificationGasLimit !== undefined)
    json['paymasterVerificationGasLimit'] = hexQuantity(op.paymasterVerificationGasLimit);
  if (op.paymasterPostOpGasLimit !== undefined)
    json['paymasterPostOpGasLimit'] = hexQuantity(op.paymasterPostOpGasLimit);
  return json;
}

/**
 * The root key's nonce. `blockNumber`: read at that block, the one the op's other facts (key list, words) were read
 * at (`readWalletOnChain`): then an op built from state a later op changed carries a used nonce and the EntryPoint
 * refuses it (AA25), whatever a lagging RPC backend answered (V13 finding 1).
 */
export async function readNonce(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<bigint> {
  return client.readContract({
    address: ENTRY_POINT,
    abi: entryPointNonceAbi,
    functionName: 'getNonce',
    args: [wallet, ROOT_NONCE_KEY],
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
}

export async function isDeployed(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<boolean> {
  const code = await client.getCode({
    address: wallet,
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  return code !== undefined && code !== '0x';
}

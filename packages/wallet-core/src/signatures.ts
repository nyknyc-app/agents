// Wrapping one passkey or ECDSA signature for the places that check it (spec §1.2, §3, §14.1):
// - userOp: WeightedValidator list with one entry, `abi.encode(bytes[] [index ‖ signature])`;
// - ERC-1271: 0x00 (Kernel's root validator) ‖ that list, over Kernel's wrapped hash;
// - ERC-6492: the 1271 signature + the wallet's factory call, for a wallet not yet deployed on that chain.
// Invariant A5: never a replayable signature (chainId 0, MAGIC_VALUE_SIG_REPLAYABLE) at launch.
import {
  concat,
  encodeAbiParameters,
  hashTypedData,
  numberToHex,
  serializeErc6492Signature,
} from 'viem';
import type { Address, Hex } from 'viem';
import { STUB_PASSKEY_SIGNATURE } from './passkey-signature.ts';

/** Kernel 3.3's EIP-712 domain name and version (fork-tests finding 7). */
const KERNEL_DOMAIN = { name: 'Kernel', version: '0.3.3' } as const;

export function validatorSignature(guardianIndex: number, passkeySignature: Hex): Hex {
  if (!Number.isInteger(guardianIndex) || guardianIndex < 0 || guardianIndex > 255)
    throw new Error('bad guardian index');
  return encodeAbiParameters(
    [{ type: 'bytes[]' }],
    [[concat([numberToHex(guardianIndex, { size: 1 }), passkeySignature])]],
  );
}

/** userOp signature for gas estimation (the bundler's `getStubSignature`). */
export const STUB_USER_OP_SIGNATURE: Hex = validatorSignature(0, STUB_PASSKEY_SIGNATURE);

/**
 * An ECDSA key's stand-in signature for gas estimation (spec §14.1): a real signature of a throwaway key over a fixed
 * hash, so it recovers to some address and the validator answers "invalid". A signature that recovers to no address
 * (all zeros) makes the validator revert (AA23, fork-tests AG1 finding 1), and a passkey's stub at an ECDSA key's
 * index reverts the same way, so an op an ECDSA key will sign is estimated with this one.
 */
export const ECDSA_STUB_SIGNATURE: Hex =
  '0x3d744c6571b27041aab67e13c3ed60c61e02b38f79a8aa3320849983ca2fcd9530f4fb034613349a6e1196433c5b8cc8cb0fb8411d143cf6e39f7a41f608fe511b';

/** The stub for the key that will sign, at its index in the wallet's list. */
export function stubUserOpSignature(kind: 'passkey' | 'ecdsa', guardianIndex: number): Hex {
  return validatorSignature(
    guardianIndex,
    kind === 'ecdsa' ? ECDSA_STUB_SIGNATURE : STUB_PASSKEY_SIGNATURE,
  );
}

/**
 * The hash the passkey signs so that `wallet.isValidSignature(hash, …)` accepts it on `chainId`: Kernel wraps every
 * 1271 hash in its own domain (chainId + wallet). Works before the wallet exists (6492).
 */
export function kernelWrappedHash(args: {
  readonly wallet: Address;
  readonly chainId: number;
  readonly hash: Hex;
}): Hex {
  if (!Number.isSafeInteger(args.chainId) || args.chainId <= 0)
    throw new Error('chainId must be a real chain (A5)');
  return hashTypedData({
    domain: { ...KERNEL_DOMAIN, chainId: args.chainId, verifyingContract: args.wallet },
    types: { Kernel: [{ name: 'hash', type: 'bytes32' }] },
    primaryType: 'Kernel',
    message: { hash: args.hash },
  });
}

export function erc1271Signature(validatorSig: Hex): Hex {
  return concat(['0x00', validatorSig]);
}

/** ERC-6492 wrapper for an undeployed wallet: abi.encode(factory, factoryData, 1271 signature) ‖ magic. */
export function erc6492Signature(args: {
  readonly factory: Address;
  readonly factoryData: Hex;
  readonly signature: Hex;
}): Hex {
  return serializeErc6492Signature({
    address: args.factory,
    data: args.factoryData,
    signature: args.signature,
  });
}

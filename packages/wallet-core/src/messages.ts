// Partner messages (spec §3): personal_sign and EIP-712, signed by one passkey in the popup (or by an ECDSA first
// signer, ecdsa-signer.ts, §14.4) through Kernel's ERC-1271 (and ERC-6492 when the wallet isn't deployed on that chain
// yet). Partners verify with 1271/6492 (OpenBook login, Zenland v2 offers).
import { hashMessage, hashTypedData } from 'viem';
import type { Address, Hex, SignableMessage, TypedDataDefinition } from 'viem';
import { encodePasskeySignature } from './passkey-signature.ts';
import type { PasskeyAssertion } from './passkey-signature.ts';
import {
  erc1271Signature,
  erc6492Signature,
  kernelWrappedHash,
  validatorSignature,
} from './signatures.ts';
import type { WalletOnChain } from './user-op.ts';

export type PartnerMessage =
  | { readonly kind: 'personal_sign'; readonly message: SignableMessage }
  | { readonly kind: 'typed_data'; readonly typedData: TypedDataDefinition };

/** The hash a verifier passes to `isValidSignature` (EIP-191 or EIP-712). */
export function partnerMessageHash(message: PartnerMessage): Hex {
  switch (message.kind) {
    case 'personal_sign':
      return hashMessage(message.message);
    case 'typed_data':
      return hashTypedData(message.typedData);
  }
}

/** What the wallet's key signs for a partner message: Kernel's wrapped hash on this chain (§3, A5). */
export function partnerMessageChallenge(
  wallet: Address,
  chainId: number,
  message: PartnerMessage,
): Hex {
  return kernelWrappedHash({ wallet, chainId, hash: partnerMessageHash(message) });
}

/** A validator signature → what the partner gets: 1271, or 6492 if the wallet isn't on this chain yet. */
export function partnerSignature(wallet: WalletOnChain, validatorSig: Hex): Hex {
  const signature = erc1271Signature(validatorSig);
  if (wallet.deployed) return signature;
  return erc6492Signature({
    factory: wallet.deployment.factory,
    factoryData: wallet.deployment.factoryData,
    signature,
  });
}

/** One Face ID; returns the signature the partner gets (1271, or 6492 if the wallet isn't on this chain yet). */
export async function signPartnerMessage(args: {
  readonly wallet: WalletOnChain;
  readonly chainId: number;
  readonly message: PartnerMessage;
  readonly guardianIndex: number;
  readonly getAssertion: (challenge: Hex) => Promise<PasskeyAssertion>;
}): Promise<Hex> {
  const challenge = partnerMessageChallenge(
    args.wallet.deployment.address,
    args.chainId,
    args.message,
  );
  const assertion = await args.getAssertion(challenge);
  return partnerSignature(
    args.wallet,
    validatorSignature(args.guardianIndex, encodePasskeySignature(assertion, challenge)),
  );
}

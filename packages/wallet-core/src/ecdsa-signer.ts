// An Ethereum key that is a wallet's signer (spec §14): a words wallet's key (the app) or an agent's key (the SDKs).
// Invariant E1 lives here. WeightedValidator also accepts an ECDSA key's signature over the `personal_sign` form of a
// hash (fork tests `test_T5_*`), so this key signs only digests computed here from data the caller hands over:
// (1) a userOp (its hash), (2) a partner message (Kernel's wrapped ERC-1271 hash), (3) its own `NyknycSigner`
// registration. There is no method that signs a given hash or a `personal_sign`, and the private key never leaves
// the closure: no getter, no viem account, nothing a generic signer could be built from.
import { hexToBigInt, isHex, size } from 'viem';
import type { Address, Hex } from 'viem';
import { privateKeyToAddress, sign } from 'viem/accounts';
import { ecdsaGuardian, guardianIndex } from './guardians.ts';
import type { EcdsaGuardian, Guardian } from './guardians.ts';
import { partnerMessageChallenge, partnerSignature } from './messages.ts';
import type { PartnerMessage } from './messages.ts';
import { signerRegistrationHash } from './signer-registration.ts';
import type { SignerPurpose } from './signer-registration.ts';
import { validatorSignature } from './signatures.ts';
import { userOpHash } from './user-op.ts';
import type { UserOp, WalletOnChain } from './user-op.ts';

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

export type EcdsaSigner = {
  readonly address: Address;
  readonly guardian: EcdsaGuardian;
  /**
   * Signs the hash of `op` (computed here) at this key's index in `guardians`: the wallet's list on that chain, read
   * there (`readGuardians`), never from the API. Throws when the key isn't in the list.
   */
  signUserOp(args: {
    readonly op: UserOp;
    readonly chainId: number;
    readonly guardians: readonly Guardian[];
  }): Promise<UserOp>;
  /** ERC-1271 (6492 before deployment) over Kernel's wrapped hash of `message` on `chainId` (§3, §14.4). */
  signMessage(args: {
    readonly wallet: WalletOnChain;
    readonly chainId: number;
    readonly message: PartnerMessage;
    readonly guardians: readonly Guardian[];
  }): Promise<Hex>;
  /** The `NyknycSigner` proof for `POST /api/wallets { firstSigner }` or `POST /api/agent/register`. */
  signRegistration(args: {
    readonly purpose: SignerPurpose;
    readonly account: string;
  }): Promise<Hex>;
};

/** Wraps a 32-byte secp256k1 private key (the words key or the agent key). Throws on anything else. */
export function ecdsaSigner(privateKey: Hex): EcdsaSigner {
  if (!isHex(privateKey, { strict: true }) || size(privateKey) !== 32)
    throw new Error('a private key is 32 bytes of hex');
  const scalar = hexToBigInt(privateKey);
  if (scalar === 0n || scalar >= SECP256K1_N) throw new Error('not a secp256k1 private key');
  const guardian = ecdsaGuardian(privateKeyToAddress(privateKey));
  // r ‖ s ‖ v, 65 bytes, low s (noble), over the digest itself.
  const signDigest = (digest: Hex): Promise<Hex> => sign({ hash: digest, privateKey, to: 'hex' });

  return Object.freeze({
    address: guardian.address,
    guardian,
    async signUserOp(args) {
      const index = guardianIndex(args.guardians, guardian);
      const signature = await signDigest(userOpHash(args.op, args.chainId));
      return { ...args.op, signature: validatorSignature(index, signature) };
    },
    async signMessage(args) {
      const index = guardianIndex(args.guardians, guardian);
      const challenge = partnerMessageChallenge(
        args.wallet.deployment.address,
        args.chainId,
        args.message,
      );
      return partnerSignature(args.wallet, validatorSignature(index, await signDigest(challenge)));
    },
    async signRegistration(args) {
      return signDigest(
        signerRegistrationHash({
          purpose: args.purpose,
          account: args.account,
          signer: guardian.address,
        }),
      );
    },
  } satisfies EcdsaSigner);
}

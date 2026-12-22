// The proof that an Ethereum key belongs to whoever registers it as a signer (spec §14.2 step 6, §14.3): the key signs
// EIP-712 `NyknycSigner(string purpose, string account, address signer)` in the domain { name: "NYKNYC", version: "1" }.
// `account` is the account id (a words wallet's first signer) or the agent id (an agent's key), both UUIDs. This digest
// is NYKNYC's own registration message (E1 case 3): the key signs it as a hash, never in `personal_sign` form. The API
// checks it with `verifySignerRegistration` before it records the address.
import { hashTypedData, hexToBigInt, isAddressEqual, recoverAddress, size, slice } from 'viem';
import type { Address, Hex } from 'viem';
import { z } from 'zod';
import { accountIdSchema } from './salt.ts';

export const SIGNER_PURPOSES = ['first signer', 'agent signer'] as const;
export type SignerPurpose = (typeof SIGNER_PURPOSES)[number];
export const signerPurposeSchema = z.enum(SIGNER_PURPOSES);

export const NYKNYC_SIGNER_DOMAIN = { name: 'NYKNYC', version: '1' } as const;
export const NYKNYC_SIGNER_TYPES = {
  NyknycSigner: [
    { name: 'purpose', type: 'string' },
    { name: 'account', type: 'string' },
    { name: 'signer', type: 'address' },
  ],
} as const;

const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export type SignerRegistration = {
  readonly purpose: SignerPurpose;
  /** The account id or the agent id (UUID). */
  readonly account: string;
  readonly signer: Address;
};

/** The digest the key signs. Throws on an unknown purpose or an account that isn't a UUID. */
export function signerRegistrationHash(registration: SignerRegistration): Hex {
  return hashTypedData({
    domain: NYKNYC_SIGNER_DOMAIN,
    types: NYKNYC_SIGNER_TYPES,
    primaryType: 'NyknycSigner',
    message: {
      purpose: signerPurposeSchema.parse(registration.purpose),
      account: accountIdSchema.parse(registration.account),
      signer: registration.signer,
    },
  });
}

/**
 * True only for a 65-byte, low-`s`, `v` 27/28 signature by `signer` over its registration. Other forms (64-byte
 * EIP-2098, high `s`) are refused: NYKNYC's own code never makes them (spec §14.1).
 */
export async function verifySignerRegistration(
  registration: SignerRegistration,
  proof: Hex,
): Promise<boolean> {
  if (size(proof) !== 65) return false;
  if (hexToBigInt(slice(proof, 32, 64)) > SECP256K1_HALF_N) return false;
  const v = hexToBigInt(slice(proof, 64, 65));
  if (v !== 27n && v !== 28n) return false;
  let hash: Hex;
  try {
    hash = signerRegistrationHash(registration);
  } catch {
    return false;
  }
  try {
    return isAddressEqual(await recoverAddress({ hash, signature: proof }), registration.signer);
  } catch {
    return false;
  }
}

// Guardians ("approvers") of a wallet as WeightedValidator stores them (spec §1.2): a passkey (P-256, type 0x02) or an
// Ethereum key (type 0x01): a words wallet's or an agent's first signer (spec §14, T5 → invariant E1).
// Entry = type (1 B) ‖ weight (3 B) ‖ key.
import { Base64 } from 'ox';
import {
  concat,
  getAddress,
  isAddressEqual,
  keccak256,
  numberToHex,
  size,
  slice,
  hexToBigInt,
  hexToNumber,
  isAddress,
  zeroAddress,
} from 'viem';
import type { Address, Hex } from 'viem';

export type PasskeyGuardian = {
  readonly type: 'passkey';
  readonly x: bigint;
  readonly y: bigint;
  /** keccak256 of the raw WebAuthn credential id bytes (same as v1 and @zerodev/webauthn-key). */
  readonly authenticatorIdHash: Hex;
};

export type EcdsaGuardian = { readonly type: 'ecdsa'; readonly address: Address };

export type Guardian = PasskeyGuardian | EcdsaGuardian;

export type GuardianEntry = { readonly guardian: Guardian; readonly weight: number };

const TYPE_BYTE = { ecdsa: '0x01', passkey: '0x02' } as const;
const PASSKEY_KEY_BYTES = 96; // x ‖ y ‖ authenticatorIdHash
const ECDSA_KEY_BYTES = 20;

/** Guardian for a new passkey. `credentialId` is the WebAuthn credential id as browsers give it (base64url). */
export function passkeyGuardian(
  publicKey: { x: bigint; y: bigint },
  credentialId: string,
): PasskeyGuardian {
  return {
    type: 'passkey',
    x: publicKey.x,
    y: publicKey.y,
    authenticatorIdHash: keccak256(Base64.toHex(credentialId)),
  };
}

/** Guardian for an Ethereum key (spec §14). Refuses the zero address and anything that isn't an address (E2). */
export function ecdsaGuardian(address: string): EcdsaGuardian {
  if (!isAddress(address, { strict: false })) throw new Error('not an Ethereum address');
  if (isAddressEqual(address, zeroAddress))
    throw new Error('the zero address is never a signer (E2)');
  return { type: 'ecdsa', address: getAddress(address) };
}

/** The key bytes the validator stores (`guardian(i, account).encodedPublicKey`). */
export function guardianKey(guardian: Guardian): Hex {
  switch (guardian.type) {
    case 'passkey':
      return concat([
        numberToHex(guardian.x, { size: 32 }),
        numberToHex(guardian.y, { size: 32 }),
        guardian.authenticatorIdHash,
      ]);
    case 'ecdsa':
      return guardian.address;
  }
}

export function encodeGuardian(entry: GuardianEntry): Hex {
  return concat([
    TYPE_BYTE[entry.guardian.type],
    numberToHex(entry.weight, { size: 3 }),
    guardianKey(entry.guardian),
  ]);
}

/** Inverse of `guardianKey` for a type byte read from the chain or from `renew` data. Throws on anything else. */
export function guardianFromKey(typeByte: Hex, key: Hex): Guardian {
  if (typeByte === TYPE_BYTE.passkey && size(key) === PASSKEY_KEY_BYTES) {
    return {
      type: 'passkey',
      x: hexToBigInt(slice(key, 0, 32)),
      y: hexToBigInt(slice(key, 32, 64)),
      authenticatorIdHash: slice(key, 64, 96),
    };
  }
  if (typeByte === TYPE_BYTE.ecdsa && size(key) === ECDSA_KEY_BYTES) {
    return { type: 'ecdsa', address: getAddress(key) };
  }
  throw new Error(`unknown guardian: type ${typeByte}, ${String(size(key))}-byte key`);
}

export function decodeGuardian(entry: Hex): GuardianEntry {
  if (size(entry) < 4) throw new Error('guardian entry too short');
  return {
    guardian: guardianFromKey(slice(entry, 0, 1), slice(entry, 4)),
    weight: hexToNumber(slice(entry, 1, 4)),
  };
}

export function sameGuardian(a: Guardian, b: Guardian): boolean {
  if (a.type === 'ecdsa' && b.type === 'ecdsa') return isAddressEqual(a.address, b.address);
  return a.type === b.type && guardianKey(a).toLowerCase() === guardianKey(b).toLowerCase();
}

/**
 * Position of `guardian` in the wallet's list: the index byte of its signature (spec §1.2). Take the list from the
 * chain (`readGuardians`), never from the client: a wrong index reverts the userOp (AA23, fork-tests finding 6).
 */
export function guardianIndex(list: readonly Guardian[], guardian: Guardian): number {
  const index = list.findIndex((g) => sameGuardian(g, guardian));
  if (index < 0) throw new Error('this key is not an approver of the wallet');
  return index;
}

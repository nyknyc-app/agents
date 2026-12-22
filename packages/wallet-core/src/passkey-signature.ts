// A passkey assertion encoded the way WeightedValidator's `_checkR1Sig` reads it (spec §1.2):
// abi.encode(authenticatorData, clientDataJSON, responseTypeLocation, r, s, usePrecompiled).
// The chain checks neither rpId nor origin (only flags and the challenge), so wallet-core checks what it can before
// anything is sent: the challenge is the hash we meant to sign, the rpId is app.nyknyc.app, Face ID was used (UV).
import { Base64 } from 'ox';
import {
  encodeAbiParameters,
  hexToBigInt,
  hexToNumber,
  sha256,
  size,
  slice,
  stringToHex,
} from 'viem';
import type { Hex } from 'viem';
import { PASSKEY_RP_ID, PASSKEY_RP_IDS } from './invariants.ts';

/** What a browser returns for one `navigator.credentials.get` (viem `WebAuthnAccount.sign` gives these fields). */
export type PasskeyAssertion = {
  readonly authenticatorData: Hex;
  readonly clientDataJSON: string;
  /** r ‖ s, 64 bytes (viem's `signature`). */
  readonly signature: Hex;
};

/** P-256 group order. The validator refuses s > n/2 (malleability), so s is normalised. */
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** WeightedValidator reads the challenge at a fixed offset: clientDataJSON must start with exactly this. */
const CLIENT_DATA_PREFIX = '{"type":"webauthn.get","challenge":"';
/** Index of `"type"` in clientDataJSON (always 1 with the prefix above). */
const RESPONSE_TYPE_LOCATION = 1n;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;

const signatureParams = [
  { name: 'authenticatorData', type: 'bytes' },
  { name: 'clientDataJSON', type: 'string' },
  { name: 'responseTypeLocation', type: 'uint256' },
  { name: 'r', type: 'uint256' },
  { name: 's', type: 'uint256' },
  { name: 'usePrecompiled', type: 'bool' },
] as const;

/** The challenge as it appears in clientDataJSON: base64url without padding. */
export function challengeText(challenge: Hex): string {
  return Base64.fromHex(challenge, { url: true, pad: false });
}

/**
 * Validator signature for one passkey assertion over `challenge`. Always `usePrecompiled = true`: the P-256
 * precompile is live on every launch chain (fork-tests finding 3); `chains.ts` refuses chains without it.
 */
export function encodePasskeySignature(assertion: PasskeyAssertion, challenge: Hex): Hex {
  const expectedStart = `${CLIENT_DATA_PREFIX}${challengeText(challenge)}"`;
  if (!assertion.clientDataJSON.startsWith(expectedStart)) {
    throw new Error(
      'passkey signed another challenge, or clientDataJSON is not in the browser format',
    );
  }
  if (size(assertion.authenticatorData) < 37) throw new Error('authenticatorData too short');
  // One of NYKNYC's two sibling rpIds (app. or new., N21), never a parent domain; the page asked for its own one, and
  // a browser never hands a page another sibling's assertion.
  const rpIdHash = slice(assertion.authenticatorData, 0, 32);
  if (!PASSKEY_RP_IDS.some((rpId) => rpIdHash === sha256(stringToHex(rpId)))) {
    throw new Error(`passkey is not for rpId ${PASSKEY_RP_IDS.join(' or ')}`);
  }
  const flags = hexToNumber(slice(assertion.authenticatorData, 32, 33));
  if ((flags & FLAG_USER_PRESENT) === 0 || (flags & FLAG_USER_VERIFIED) === 0) {
    throw new Error('passkey was used without user verification (Face ID / PIN)');
  }
  if (size(assertion.signature) !== 64)
    throw new Error('passkey signature must be r ‖ s, 64 bytes');
  const r = hexToBigInt(slice(assertion.signature, 0, 32));
  const rawS = hexToBigInt(slice(assertion.signature, 32, 64));
  if (r === 0n || r >= P256_N || rawS === 0n || rawS >= P256_N)
    throw new Error('passkey signature out of range');
  const s = rawS > P256_N / 2n ? P256_N - rawS : rawS;
  return encodeAbiParameters(signatureParams, [
    assertion.authenticatorData,
    assertion.clientDataJSON,
    RESPONSE_TYPE_LOCATION,
    r,
    s,
    true,
  ]);
}

/**
 * Stand-in signature with the size and shape of a real one, for gas estimation only (bundlers simulate validation
 * with it). It never validates. Both rpIds have 14 characters, so it has the size of a real one on either site.
 */
export const STUB_PASSKEY_SIGNATURE: Hex = encodeAbiParameters(signatureParams, [
  `${sha256(stringToHex(PASSKEY_RP_ID))}0500000000`,
  `${CLIENT_DATA_PREFIX}${'A'.repeat(43)}","origin":"https://${PASSKEY_RP_ID}","crossOrigin":false}`,
  RESPONSE_TYPE_LOCATION,
  P256_N / 3n,
  P256_N / 5n,
  true,
]);

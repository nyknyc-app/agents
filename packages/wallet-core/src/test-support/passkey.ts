// Test-only passkey (not exported from index.ts): a P-256 key that answers like a browser's
// `navigator.credentials.get` for app.nyknyc.app. Same keys as the fork tests' `Passkey.make(label)`
// (contracts/test/fork/lib/Passkey.sol): private key = keccak256(label) mod (n − 1) + 1, credential id =
// "credential:" + label.
import { Base64, P256, WebAuthnP256 } from 'ox';
import { concat, hexToBigInt, keccak256, numberToHex, stringToHex } from 'viem';
import type { Hex } from 'viem';
import { passkeyGuardian } from '../guardians.ts';
import type { PasskeyGuardian } from '../guardians.ts';
import { PASSKEY_RP_ID } from '../invariants.ts';
import { P256_N } from '../passkey-signature.ts';
import type { PasskeyAssertion } from '../passkey-signature.ts';

export type TestPasskey = {
  readonly label: string;
  readonly privateKey: Hex;
  readonly credentialId: string;
  readonly guardian: PasskeyGuardian;
};

export type AssertionOptions = {
  readonly rpId?: string;
  /** Authenticator flags: 0x05 = user present + user verified (Face ID). */
  readonly flag?: number;
};

export function makePasskey(label: string): TestPasskey {
  const privateKey = numberToHex(
    (hexToBigInt(keccak256(stringToHex(label))) % (P256_N - 1n)) + 1n,
    { size: 32 },
  );
  const { x, y } = P256.getPublicKey({ privateKey });
  const credentialId = Base64.fromString(`credential:${label}`, { url: true, pad: false });
  return { label, privateKey, credentialId, guardian: passkeyGuardian({ x, y }, credentialId) };
}

/** Deterministic assertion over `challenge`, in the exact format browsers produce (and Passkey.sol mimics). */
export function assert(
  passkey: TestPasskey,
  challenge: Hex,
  options: AssertionOptions = {},
): PasskeyAssertion {
  const rpId = options.rpId ?? PASSKEY_RP_ID;
  const { metadata, payload } = WebAuthnP256.getSignPayload({
    challenge,
    rpId,
    origin: `https://${rpId}`,
    crossOrigin: false,
    flag: options.flag ?? 0x05,
    signCount: 1,
  });
  const signature = P256.sign({
    payload,
    privateKey: passkey.privateKey,
    hash: true,
    extraEntropy: false,
  });
  return {
    authenticatorData: metadata.authenticatorData,
    clientDataJSON: metadata.clientDataJSON,
    signature: concat([
      numberToHex(signature.r, { size: 32 }),
      numberToHex(signature.s, { size: 32 }),
    ]),
  };
}

/** Async form for `signUserOp` / `signPartnerMessage`. */
export function getAssertion(passkey: TestPasskey, options: AssertionOptions = {}) {
  return (challenge: Hex): Promise<PasskeyAssertion> =>
    Promise.resolve(assert(passkey, challenge, options));
}

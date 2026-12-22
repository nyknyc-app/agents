import { P256, WebAuthnP256 } from 'ox';
import { concat, decodeAbiParameters, keccak256, numberToHex, stringToHex } from 'viem';
import { describe, expect, it } from 'vitest';
import { P256_N, STUB_PASSKEY_SIGNATURE, encodePasskeySignature } from './passkey-signature.ts';
import { assert, makePasskey } from './test-support/passkey.ts';

const phone = makePasskey('phone');
const challenge = keccak256(stringToHex('a userOp hash'));
const params = [
  { type: 'bytes' },
  { type: 'string' },
  { type: 'uint256' },
  { type: 'uint256' },
  { type: 'uint256' },
  { type: 'bool' },
] as const;

describe('passkey signature for WeightedValidator (spec §1.2)', () => {
  it('encodes a browser assertion with usePrecompiled = true and a signature that verifies', () => {
    const assertion = assert(phone, challenge);
    const [authenticatorData, clientDataJSON, typeLocation, r, s, usePrecompiled] =
      decodeAbiParameters(params, encodePasskeySignature(assertion, challenge));
    expect(typeLocation).toBe(1n);
    expect(usePrecompiled).toBe(true);
    expect(s <= P256_N / 2n).toBe(true);
    const valid = WebAuthnP256.verify({
      challenge,
      publicKey: P256.getPublicKey({ privateKey: phone.privateKey }),
      signature: { r, s },
      metadata: {
        authenticatorData,
        clientDataJSON,
        challengeIndex: 23,
        typeIndex: 1,
        userVerificationRequired: true,
      },
    });
    expect(valid).toBe(true);
  });

  it('normalises a high s (the validator refuses malleable signatures)', () => {
    const assertion = assert(phone, challenge);
    const r = BigInt(`0x${assertion.signature.slice(2, 66)}`);
    const s = BigInt(`0x${assertion.signature.slice(66)}`);
    const high = {
      ...assertion,
      signature: concat([numberToHex(r, { size: 32 }), numberToHex(P256_N - s, { size: 32 })]),
    };
    expect(encodePasskeySignature(high, challenge)).toBe(
      encodePasskeySignature(assertion, challenge),
    );
  });

  it('refuses an assertion over another challenge', () => {
    expect(() => encodePasskeySignature(assert(phone, keccak256('0x01')), challenge)).toThrow(
      /another challenge/,
    );
  });

  it('refuses a passkey of another site (rpId), the parent domain included', () => {
    for (const rpId of ['nyknyc.app', 'old.nyknyc.app', 'app-staging.nyknyc.app', 'evil.example'])
      expect(() => encodePasskeySignature(assert(phone, challenge, { rpId }), challenge)).toThrow(
        /rpId/,
      );
  });

  it('takes a passkey of the testnet site new.nyknyc.app (N21), same size as the stub', () => {
    const signature = encodePasskeySignature(
      assert(phone, challenge, { rpId: 'new.nyknyc.app' }),
      challenge,
    );
    expect(signature.length).toBe(
      encodePasskeySignature(assert(phone, challenge), challenge).length,
    );
  });

  it('refuses an assertion without user verification', () => {
    expect(() =>
      encodePasskeySignature(assert(phone, challenge, { flag: 0x01 }), challenge),
    ).toThrow(/user verification/);
  });

  it('refuses malformed signatures', () => {
    const assertion = assert(phone, challenge);
    expect(() => encodePasskeySignature({ ...assertion, signature: '0x1234' }, challenge)).toThrow(
      /64 bytes/,
    );
    const zero = {
      ...assertion,
      signature: concat([numberToHex(0, { size: 32 }), numberToHex(1, { size: 32 })]),
    };
    expect(() => encodePasskeySignature(zero, challenge)).toThrow(/out of range/);
  });

  it('has a stub of the same shape as a real signature (gas estimation)', () => {
    const real = encodePasskeySignature(assert(phone, challenge), challenge);
    expect(STUB_PASSKEY_SIGNATURE.length).toBe(real.length);
  });
});

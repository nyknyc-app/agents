import { Base64 } from 'ox';
import { keccak256, stringToHex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  decodeGuardian,
  ecdsaGuardian,
  encodeGuardian,
  guardianIndex,
  sameGuardian,
} from './guardians.ts';
import type { EcdsaGuardian } from './guardians.ts';
import { makePasskey } from './test-support/passkey.ts';

const phone = makePasskey('phone').guardian;
const laptop = makePasskey('laptop').guardian;
const metamask: EcdsaGuardian = {
  type: 'ecdsa',
  address: '0x00000000000000000000000000000000000000a1',
};

describe('guardians (spec §1.2)', () => {
  it('a passkey entry is 0x02 ‖ weight ‖ x ‖ y ‖ keccak256(credential id) = 100 bytes', () => {
    const entry = encodeGuardian({ guardian: phone, weight: 100 });
    expect(entry.length).toBe(2 + 200);
    expect(entry.startsWith('0x02000064')).toBe(true);
    expect(phone.authenticatorIdHash).toBe(keccak256(stringToHex('credential:phone')));
    expect(Base64.toString(makePasskey('phone').credentialId)).toBe('credential:phone');
  });

  it('an Ethereum key entry is 0x01 ‖ weight ‖ address = 24 bytes', () => {
    expect(encodeGuardian({ guardian: metamask, weight: 100 })).toBe(
      '0x0100006400000000000000000000000000000000000000a1',
    );
  });

  it('decodes what it encodes', () => {
    for (const guardian of [phone, metamask]) {
      const decoded = decodeGuardian(encodeGuardian({ guardian, weight: 100 }));
      expect(decoded.weight).toBe(100);
      expect(sameGuardian(decoded.guardian, guardian)).toBe(true);
    }
  });

  it('refuses unknown guardian types and wrong key sizes', () => {
    expect(() => decodeGuardian('0x03000064aa')).toThrow(/unknown guardian/);
    expect(() => decodeGuardian('0x02000064aa')).toThrow(/unknown guardian/);
  });

  it('finds a key index in the on-chain list, and refuses a stranger', () => {
    expect(guardianIndex([phone, laptop], laptop)).toBe(1);
    expect(() => guardianIndex([phone], laptop)).toThrow(/not an approver/);
  });
});

describe('ecdsaGuardian (spec §14, E2)', () => {
  it('checksums the address and refuses the zero address or a non-address', () => {
    expect(ecdsaGuardian('0x00000000000000000000000000000000000a6e17')).toEqual({
      type: 'ecdsa',
      address: '0x00000000000000000000000000000000000a6E17',
    });
    expect(() => ecdsaGuardian('0x0000000000000000000000000000000000000000')).toThrow(/E2/);
    expect(() => ecdsaGuardian('0x1234')).toThrow(/not an Ethereum address/);
  });

  it('encodes as type 0x01 ‖ weight ‖ address (24 bytes, WalletEncoding.ecdsaGuardian)', () => {
    expect(
      encodeGuardian({
        guardian: ecdsaGuardian('0x00000000000000000000000000000000000a6e17'),
        weight: 100,
      }),
    ).toBe('0x0100006400000000000000000000000000000000000a6E17');
  });
});

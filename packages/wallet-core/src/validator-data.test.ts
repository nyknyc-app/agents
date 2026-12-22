import { concat, encodeAbiParameters, numberToHex } from 'viem';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { encodeGuardian } from './guardians.ts';
import type { Guardian } from './guardians.ts';
import { makePasskey } from './test-support/passkey.ts';
import {
  UnsafeGuardianSetError,
  decodeValidatorData,
  encodeValidatorData,
} from './validator-data.ts';

const phone = makePasskey('phone').guardian;
const laptop = makePasskey('laptop').guardian;

/** Validator data with any threshold and weights: what an attacker (or a bug) could hand to `renew`. */
function rawData(
  threshold: number,
  entries: { guardian: Guardian; weight: number }[],
  delay = 0,
): Hex {
  return concat([
    numberToHex(threshold, { size: 3 }),
    numberToHex(delay, { size: 6 }),
    encodeAbiParameters([{ type: 'bytes[]' }], [entries.map(encodeGuardian)]),
  ]);
}

function reasonOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof UnsafeGuardianSetError ? error.reason : 'other-error';
  }
}

describe('A3: never threshold 0, never another weight, never an empty list', () => {
  it('builds threshold 100 with every weight 100', () => {
    const data = encodeValidatorData([phone, laptop]);
    expect(data.startsWith('0x000064000000000000')).toBe(true);
    expect(decodeValidatorData(data).entries.map((e) => e.weight)).toEqual([100, 100]);
  });

  it('refuses to build an empty list (any signature would then be valid)', () => {
    expect(reasonOf(() => encodeValidatorData([]))).toBe('no-guardians');
  });

  it('refuses to build a list with the same key twice', () => {
    expect(reasonOf(() => encodeValidatorData([phone, phone]))).toBe('duplicate-guardian');
  });

  it('refuses to accept threshold 0 (the fork-tested takeover)', () => {
    expect(
      reasonOf(() => decodeValidatorData(rawData(0, [{ guardian: phone, weight: 100 }]))),
    ).toBe('threshold');
  });

  it('refuses any threshold other than 100, even a "safer" 200', () => {
    expect(
      reasonOf(() =>
        decodeValidatorData(
          rawData(200, [
            { guardian: phone, weight: 100 },
            { guardian: laptop, weight: 100 },
          ]),
        ),
      ),
    ).toBe('threshold');
    expect(
      reasonOf(() => decodeValidatorData(rawData(1, [{ guardian: phone, weight: 100 }]))),
    ).toBe('threshold');
  });

  it('refuses weights other than 100', () => {
    expect(
      reasonOf(() => decodeValidatorData(rawData(100, [{ guardian: phone, weight: 0 }]))),
    ).toBe('weight');
    expect(
      reasonOf(() =>
        decodeValidatorData(
          rawData(100, [
            { guardian: phone, weight: 50 },
            { guardian: laptop, weight: 50 },
          ]),
        ),
      ),
    ).toBe('weight');
  });

  it('refuses an empty list in incoming data', () => {
    expect(reasonOf(() => decodeValidatorData(rawData(100, [])))).toBe('no-guardians');
    expect(reasonOf(() => decodeValidatorData(rawData(0, [])))).toBe('threshold');
  });

  it('accepts only canonical bytes (no delay, no trailing data)', () => {
    const good = encodeValidatorData([phone]);
    expect(() => decodeValidatorData(rawData(100, [{ guardian: phone, weight: 100 }], 5))).toThrow(
      /canonical/,
    );
    expect(() => decodeValidatorData(concat([good, '0x00']))).toThrow(/canonical/);
    expect(() => decodeValidatorData('0x0000')).toThrow(/too short/);
  });
});

describe('E2: ECDSA keys in the list (spec §14.1)', () => {
  const agent = { type: 'ecdsa', address: '0x00000000000000000000000000000000000a6E17' } as const;
  const zero = { type: 'ecdsa', address: '0x0000000000000000000000000000000000000000' } as const;

  it('builds and reads back a list with an ECDSA key first, then passkeys', () => {
    const data = encodeValidatorData([agent, phone, laptop]);
    expect(decodeValidatorData(data).entries.map((e) => e.guardian)).toEqual([
      agent,
      phone,
      laptop,
    ]);
  });

  it('refuses the zero address, built or decoded', () => {
    expect(reasonOf(() => encodeValidatorData([zero]))).toBe('zero-address');
    expect(reasonOf(() => encodeValidatorData([phone, zero]))).toBe('zero-address');
    expect(
      reasonOf(() => decodeValidatorData(rawData(100, [{ guardian: zero, weight: 100 }]))),
    ).toBe('zero-address');
  });

  it('refuses the same ECDSA key twice, whatever its letter case', () => {
    const lower = { type: 'ecdsa', address: agent.address.toLowerCase() as `0x${string}` } as const;
    expect(reasonOf(() => encodeValidatorData([agent, phone, lower]))).toBe('duplicate-guardian');
  });

  it('refuses more than 10 keys, built or decoded', () => {
    const keys = (n: number) =>
      Array.from({ length: n }, (_, i): Guardian => ({
        type: 'ecdsa',
        address: numberToHex(i + 1, { size: 20 }),
      }));
    expect(reasonOf(() => encodeValidatorData(keys(10)))).toBeNull();
    expect(reasonOf(() => encodeValidatorData(keys(11)))).toBe('too-many-guardians');
    expect(
      reasonOf(() =>
        decodeValidatorData(
          rawData(
            100,
            keys(11).map((guardian) => ({ guardian, weight: 100 })),
          ),
        ),
      ),
    ).toBe('too-many-guardians');
  });
});

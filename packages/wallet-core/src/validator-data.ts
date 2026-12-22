// WeightedValidator install / `renew` data (spec §1.2): threshold (3 B) ‖ delay (6 B, unused) ‖ abi.encode(bytes[]).
// Invariant A3 lives here: wallet-core never builds this data unless threshold = 100, every weight = 100 and there is
// at least one guardian. Threshold 0 makes the validator accept ANY signature (fork test ThresholdZero.t.sol).
// Invariant E2 too (spec §14.1): no zero-address ECDSA key, no key twice, at most MAX_GUARDIANS keys.
import {
  concat,
  decodeAbiParameters,
  encodeAbiParameters,
  hexToNumber,
  numberToHex,
  size,
  isAddressEqual,
  slice,
  zeroAddress,
} from 'viem';
import type { Hex } from 'viem';
import { decodeGuardian, encodeGuardian, sameGuardian } from './guardians.ts';
import type { Guardian, GuardianEntry } from './guardians.ts';
import { GUARDIAN_THRESHOLD, GUARDIAN_WEIGHT, MAX_GUARDIANS } from './invariants.ts';

export type ValidatorData = {
  readonly threshold: number;
  readonly delay: number;
  readonly entries: readonly GuardianEntry[];
};

export type UnsafeReason =
  | 'threshold'
  | 'weight'
  | 'no-guardians'
  | 'duplicate-guardian'
  | 'too-many-guardians'
  | 'zero-address';

/** Thrown instead of building or accepting a guardian set that breaks A2/A3. The popup shows it as a refusal. */
export class UnsafeGuardianSetError extends Error {
  readonly reason: UnsafeReason;
  constructor(reason: UnsafeReason, detail: string) {
    super(`unsafe guardian set (A3, ${reason}): ${detail}`);
    this.name = 'UnsafeGuardianSetError';
    this.reason = reason;
  }
}

const guardianListParams = [{ name: 'guardians', type: 'bytes[]' }] as const;

/** A3 + E2 check. Every path that builds or decodes validator data calls it. */
export function assertSafeGuardianSet(data: ValidatorData): void {
  if (data.threshold !== GUARDIAN_THRESHOLD) {
    throw new UnsafeGuardianSetError(
      'threshold',
      `threshold ${String(data.threshold)}, must be ${String(GUARDIAN_THRESHOLD)}`,
    );
  }
  if (data.entries.length === 0)
    throw new UnsafeGuardianSetError('no-guardians', 'the list is empty');
  if (data.entries.length > MAX_GUARDIANS)
    throw new UnsafeGuardianSetError(
      'too-many-guardians',
      `${String(data.entries.length)} keys, at most ${String(MAX_GUARDIANS)}`,
    );
  data.entries.forEach((entry, i) => {
    if (entry.weight !== GUARDIAN_WEIGHT) {
      throw new UnsafeGuardianSetError(
        'weight',
        `guardian ${String(i)} has weight ${String(entry.weight)}`,
      );
    }
    if (entry.guardian.type === 'ecdsa' && isAddressEqual(entry.guardian.address, zeroAddress)) {
      throw new UnsafeGuardianSetError('zero-address', `guardian ${String(i)} is the zero address`);
    }
    if (
      data.entries.slice(0, i).some((earlier) => sameGuardian(earlier.guardian, entry.guardian))
    ) {
      throw new UnsafeGuardianSetError(
        'duplicate-guardian',
        `guardian ${String(i)} is listed twice`,
      );
    }
  });
}

/** Validator data for this exact guardian list, in this order (the order sets each guardian's signature index). */
export function encodeValidatorData(guardians: readonly Guardian[]): Hex {
  const data: ValidatorData = {
    threshold: GUARDIAN_THRESHOLD,
    delay: 0,
    entries: guardians.map((guardian) => ({ guardian, weight: GUARDIAN_WEIGHT })),
  };
  assertSafeGuardianSet(data);
  return concat([
    numberToHex(data.threshold, { size: 3 }),
    numberToHex(data.delay, { size: 6 }),
    encodeAbiParameters(guardianListParams, [data.entries.map(encodeGuardian)]),
  ]);
}

/** Parses validator data from anywhere (a `renew` call, recovery data) and refuses it unless it passes A3. */
export function decodeValidatorData(data: Hex): ValidatorData {
  if (size(data) < 9) throw new Error('validator data too short');
  const [list] = decodeAbiParameters(guardianListParams, slice(data, 9));
  const decoded: ValidatorData = {
    threshold: hexToNumber(slice(data, 0, 3)),
    delay: hexToNumber(slice(data, 3, 9)),
    entries: list.map(decodeGuardian),
  };
  assertSafeGuardianSet(decoded);
  // Only the exact bytes wallet-core itself would build are accepted: no trailing data, no delay, no odd encodings.
  if (
    encodeValidatorData(decoded.entries.map((e) => e.guardian)).toLowerCase() !== data.toLowerCase()
  ) {
    throw new Error('validator data is not in canonical form');
  }
  return decoded;
}

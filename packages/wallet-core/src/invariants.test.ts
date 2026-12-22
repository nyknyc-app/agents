import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_WORDS_COUNT,
  BACKUP_WORDS_GUARDIAN_WEIGHT,
  BACKUP_WORDS_HELPER_SALT_DOMAIN,
  BACKUP_WORDS_PATH,
  BACKUP_WORDS_THRESHOLD,
  COMPLETION_CALL_GAS_PER_EXTRA_KEY,
  COMPLETION_MIN_CALL_GAS,
  completionCallGas,
  GAS_MARGIN_CAP_USD_MICROS,
  GAS_MARGIN_PERCENT,
  PAID_BALANCE_CAP_USD_MICROS,
  GUARDIAN_THRESHOLD,
  GUARDIAN_WEIGHT,
  LAUNCH_WALLET_INDEX,
  PASSKEY_RP_ID,
  PASSKEY_RP_IDS,
  passkeyRpIdFor,
  TESTNET_PASSKEY_RP_ID,
  RECOVERY_DELAY_SECONDS,
  WALLET_SALT_DOMAIN,
  AGENT_SALT_DOMAIN,
  MAX_GUARDIANS,
  WORDS_KDF_ITERATIONS,
  WORDS_PASSWORD_MIN_LENGTH,
  WORDS_WALLET_PATH,
} from './invariants.ts';

// These tests exist so that a change to a product decision is a visible, deliberate diff.
describe('invariants', () => {
  it('passkeys use rpId app.nyknyc.app (N16), the testnet site new.nyknyc.app (N21), never a parent domain', () => {
    expect(PASSKEY_RP_ID).toBe('app.nyknyc.app');
    expect(TESTNET_PASSKEY_RP_ID).toBe('new.nyknyc.app');
    expect(PASSKEY_RP_IDS).toEqual(['app.nyknyc.app', 'new.nyknyc.app']);
    expect(passkeyRpIdFor('mainnets')).toBe('app.nyknyc.app');
    expect(passkeyRpIdFor('testnets')).toBe('new.nyknyc.app');
    // The stub signature's size assumes both have the same length (passkey-signature.ts).
    expect(TESTNET_PASSKEY_RP_ID.length).toBe(PASSKEY_RP_ID.length);
  });

  it('one guardian always signs alone, and the threshold is never 0 (A2, A3)', () => {
    expect(GUARDIAN_THRESHOLD).toBe(100);
    expect(GUARDIAN_WEIGHT).toBe(GUARDIAN_THRESHOLD);
  });

  it('recovery waits 3 days (S7)', () => {
    expect(RECOVERY_DELAY_SECONDS).toBe(259_200);
  });

  it('backup words: 12 words, standard path, the helper as the only guardian (N19, B1)', () => {
    expect(BACKUP_WORDS_COUNT).toBe(12);
    expect(BACKUP_WORDS_PATH).toBe("m/44'/60'/0'/0/0");
    expect(BACKUP_WORDS_HELPER_SALT_DOMAIN).toBe('nyknyc.v2.backup-words');
    expect(BACKUP_WORDS_GUARDIAN_WEIGHT).toBe(1);
    expect(BACKUP_WORDS_THRESHOLD).toBe(BACKUP_WORDS_GUARDIAN_WEIGHT);
  });

  it('a recovery completion goes out with 300k call gas + 700k per extra key (V13 M1)', () => {
    expect(COMPLETION_MIN_CALL_GAS).toBe(300_000n);
    expect(COMPLETION_CALL_GAS_PER_EXTRA_KEY).toBe(700_000n);
    expect(completionCallGas(1)).toBe(300_000n);
    expect(completionCallGas(2)).toBe(1_000_000n);
    expect(() => completionCallGas(0)).toThrow();
    // the fork tests measure against the same number (BackupWords.t.sol test_M1_completionCallGasFloor)
    const sol = readFileSync(
      new URL('../../../contracts/test/fork/lib/BackupWordsEncoding.sol', import.meta.url),
      'utf8',
    );
    const match = /COMPLETION_MIN_CALL_GAS = ([0-9_]+);/.exec(sol);
    expect(BigInt(match?.[1]?.replaceAll('_', '') ?? '0')).toBe(COMPLETION_MIN_CALL_GAS);
  });

  it('wallet salts use the v2 domain and wallet index 0 at launch (spec §1.1)', () => {
    expect(WALLET_SALT_DOMAIN).toBe('nyknyc.v2');
    expect(LAUNCH_WALLET_INDEX).toBe(0);
  });

  it('gas margin is 100 %, capped at $0.50 (N14)', () => {
    expect(GAS_MARGIN_PERCENT).toBe(100n);
    expect(GAS_MARGIN_CAP_USD_MICROS).toBe(500_000n);
    expect(PAID_BALANCE_CAP_USD_MICROS).toBe(1_000_000_000n);
  });

  it('ECDSA first signers (spec §14): the words path is not the standard one, agents have their own salt, ≤ 10 keys', () => {
    expect(WORDS_WALLET_PATH).toBe("m/44'/60'/0'/0/1717");
    expect(WORDS_WALLET_PATH).not.toBe(BACKUP_WORDS_PATH);
    expect(WORDS_PASSWORD_MIN_LENGTH).toBe(12);
    expect(WORDS_KDF_ITERATIONS).toBe(600_000);
    expect(AGENT_SALT_DOMAIN).toBe('nyknyc.v2.agent');
    expect(AGENT_SALT_DOMAIN).not.toBe(WALLET_SALT_DOMAIN);
    expect(MAX_GUARDIANS).toBe(10);
  });
});

import { describe, expect, it } from 'vitest';
import { backupWordsPrivateKey } from './backup-words.ts';
import { ecdsaGuardian } from './guardians.ts';
import { accountIdToUint, walletSalt } from './salt.ts';
import { walletAddress } from './wallet.ts';
import {
  createWordsWallet,
  entropyToWords,
  wordsToEntropy,
  wordsWalletSigner,
} from './words-wallet.ts';
import { newBackupWords } from './backup-words.ts';
import { privateKeyToAddress } from 'viem/accounts';

/** The public Foundry phrase: its keys are known to everyone, a fixed input only. */
const WORDS = 'test test test test test test test test test test test junk';
/** `cast wallet address --mnemonic … --mnemonic-derivation-path "m/44'/60'/0'/0/1717"` (Foundry 1.10.1). */
const WORDS_ADDRESS = '0x09A15B5997274FD153601564128eE97082055EA7';

describe('words wallets (spec §14.2)', () => {
  it("derive the key at m/44'/60'/0'/0/1717, not the address MetaMask shows for the same words", () => {
    const signer = wordsWalletSigner(WORDS);
    expect(signer.address).toBe(WORDS_ADDRESS);
    expect(signer.address).not.toBe(privateKeyToAddress(backupWordsPrivateKey(WORDS)));
  });

  it('take words as typed (case, spaces) and refuse wrong ones', () => {
    expect(wordsWalletSigner(`  ${WORDS.toUpperCase().replaceAll(' ', '   ')} `).address).toBe(
      WORDS_ADDRESS,
    );
    expect(() => wordsWalletSigner(WORDS.replace('junk', 'test'))).toThrow(/not a valid/);
    expect(() => wordsWalletSigner('test test test')).toThrow(/expected 12 words/);
  });

  it("the wallet is the account's wallet with the words key as its only signer", () => {
    const accountId = accountIdToUint('00000000-0000-4000-8000-000000000001');
    const wallet = createWordsWallet({ accountId, walletIndex: 0, signer: WORDS_ADDRESS });
    expect(wallet.initialGuardians).toEqual([ecdsaGuardian(WORDS_ADDRESS)]);
    expect(wallet.salt).toBe(walletSalt(accountId, 0));
    expect(wallet.address).toBe(walletAddress([ecdsaGuardian(WORDS_ADDRESS)], wallet.salt));
  });
});

describe('words ↔ entropy (BIP-39, 12 words)', () => {
  // The BIP-39 reference vectors (trezor/python-mnemonic vectors.json, 128-bit ones).
  const VECTORS: [string, string][] = [
    [
      '0x00000000000000000000000000000000',
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    ],
    [
      '0x7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f',
      'legal winner thank year wave sausage worth useful legal winner thank yellow',
    ],
    [
      '0x80808080808080808080808080808080',
      'letter advice cage absurd amount doctor acoustic avoid letter advice cage above',
    ],
    ['0xffffffffffffffffffffffffffffffff', 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong'],
    [
      '0x9e885d952ad362caeb4efe34a8e91bd2',
      'ozone drill grab fiber curtain grace pudding thank cruise elder eight picnic',
    ],
    [
      '0xc0ba5a8e914111210f2bd131f3d5e08d',
      'scheme spot photo card baby mountain device kick cradle pact join borrow',
    ],
  ];

  it.each(VECTORS)('%s ↔ the reference words', (entropy, words) => {
    expect(entropyToWords(entropy as `0x${string}`)).toBe(words);
    expect(wordsToEntropy(words)).toBe(entropy);
  });

  it('round-trips random words and refuses anything but 16 bytes or valid words', () => {
    for (let i = 0; i < 20; i++) {
      const words = newBackupWords();
      expect(entropyToWords(wordsToEntropy(words))).toBe(words);
    }
    expect(() => entropyToWords('0x00')).toThrow(/16 bytes/);
    expect(() => wordsToEntropy(WORDS.replace('junk', 'test'))).toThrow(/not a valid/);
  });
});

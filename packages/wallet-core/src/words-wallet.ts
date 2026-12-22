// Words wallets (spec §14.2, W1–W3): a wallet whose first signer is the key of 12 BIP-39 words, for devices that
// can't make a passkey. The words are the wallet's only words: never also backup words (§6). Their key sits at
// WORDS_WALLET_PATH, not the standard path, so words typed into another wallet don't hand it this signer (T5, T19).
// The words, the key and the password never leave the browser (E3); the API gets the address and a registration
// proof (`signRegistration({ purpose: 'first signer', account })`).
import { Mnemonic } from 'ox';
import { bytesToHex, hexToBytes, sha256 } from 'viem';
import type { Address, Hex } from 'viem';
import { BackupWordsError, parseBackupWords } from './backup-words.ts';
import { ecdsaSigner } from './ecdsa-signer.ts';
import type { EcdsaSigner } from './ecdsa-signer.ts';
import { ecdsaGuardian } from './guardians.ts';
import { BACKUP_WORDS_COUNT, WORDS_WALLET_PATH } from './invariants.ts';
import { createWallet } from './wallet.ts';
import type { WalletDeployment } from './wallet.ts';

/**
 * The words' signer (E1: it signs only userOps, partner messages and its own registration). Throws `BackupWordsError`
 * on words that aren't 12 valid BIP-39 English words. Keep it only while signing, then drop it.
 */
export function wordsWalletSigner(words: string): EcdsaSigner {
  return ecdsaSigner(
    Mnemonic.toPrivateKey(parseBackupWords(words), { path: WORDS_WALLET_PATH, as: 'Hex' }),
  );
}

/** An account's wallet guarded by its words key alone (init data `[words address]`, salt §1.1). */
export function createWordsWallet(args: {
  readonly accountId: bigint;
  readonly walletIndex: number;
  readonly signer: Address;
}): WalletDeployment {
  return createWallet({
    accountId: args.accountId,
    walletIndex: args.walletIndex,
    firstPasskey: ecdsaGuardian(args.signer),
  });
}

/** A words wallet's 128 bits (spec §14.2 step 5): what the browser keeps encrypted instead of the phrase. */
export const WORDS_ENTROPY_BYTES = 16;

/**
 * BIP-39 the plain way, for 12 words only: 16 bytes of entropy ‖ the first 4 bits of their sha256 = 132 bits = 12
 * indices of 11 bits into the English list. `wordsToEntropy(entropyToWords(e)) === e`; vectors from the BIP's
 * reference set in the test.
 */
export function entropyToWords(entropy: Hex): string {
  const bytes = hexToBytes(entropy);
  if (bytes.length !== WORDS_ENTROPY_BYTES)
    throw new BackupWordsError('expected 16 bytes of entropy');
  const checksum = (hexToBytes(sha256(bytes))[0] ?? 0) >> 4;
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  bits = (bits << 4n) | BigInt(checksum);
  const words: string[] = [];
  for (let i = BACKUP_WORDS_COUNT - 1; i >= 0; i--) {
    const word = Mnemonic.english[Number((bits >> BigInt(i * 11)) & 0x7ffn)];
    if (word === undefined) throw new BackupWordsError('word index out of range');
    words.push(word);
  }
  return words.join(' ');
}

/** The 16 bytes behind 12 valid words (as typed: `parseBackupWords` first, so the checksum is checked). */
export function wordsToEntropy(input: string): Hex {
  const words = parseBackupWords(input).split(' ');
  let bits = 0n;
  for (const word of words) {
    const index = Mnemonic.english.indexOf(word);
    if (index < 0) throw new BackupWordsError('not a BIP-39 English word');
    bits = (bits << 11n) | BigInt(index);
  }
  const entropy = bits >> 4n;
  const out = new Uint8Array(WORDS_ENTROPY_BYTES);
  for (let i = WORDS_ENTROPY_BYTES - 1, rest = entropy; i >= 0; i--, rest >>= 8n)
    out[i] = Number(rest & 0xffn);
  return bytesToHex(out);
}

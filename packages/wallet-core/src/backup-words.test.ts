import {
  concat,
  createPublicClient,
  custom,
  decodeAbiParameters,
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  isAddress,
  keccak256,
  parseAbi,
  slice,
  stringToHex,
  getAddress,
  zeroAddress,
} from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { KernelV3_3AccountAbi } from './abis.ts';
import { RECOVERY_ACTION, WEIGHTED_ECDSA_VALIDATOR, WEIGHTED_VALIDATOR } from './addresses.ts';
import {
  BackupWordsError,
  DO_RECOVERY_SELECTOR,
  HELPER_STUB_SIGNATURE,
  approveRecoveryCall,
  backupWordsPrivateKey,
  decodeWordsRecoveryCallData,
  isWordsNonce,
  startRecoveryCallData,
  backupWordsSetupCalls,
  helperAddress,
  helperFactoryData,
  helperWordsAddress,
  readHelperRan,
  readWordsEverInstalled,
  newBackupWords,
  parseBackupWords,
  proposalHash,
  readProposal,
  readWordsGuardian,
  readWordsWiring,
  removeWordsCall,
  weightedEcdsaValidatorAbi,
  wordsNonceKey,
  wordsRecoveryCallData,
  wordsValidatorData,
} from './backup-words.ts';
import { decodeExecute, encodeExecute } from './calls.ts';
import { ROOT_NONCE_KEY } from './user-op.ts';
import { decodeValidatorData, UnsafeGuardianSetError } from './validator-data.ts';
import { fakeChain } from './test-support/fake-chain.ts';
import { makePasskey } from './test-support/passkey.ts';

// The well-known Foundry/Hardhat test phrase: its first key is public, so it checks the path, never a real wallet.
const TEST_WORDS = 'test test test test test test test test test test test junk';
const TEST_WORDS_ADDRESS: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const WALLET: Address = '0x020E64C2AeE92E1af9f8fB0dC626b0f38E2cd4eA';
const ZERO_HASH: Hex = `0x${'00'.repeat(32)}`;

describe('the words (N19)', () => {
  it('makes 12 valid, different words each time', () => {
    const a = newBackupWords();
    const b = newBackupWords();
    expect(a.split(' ')).toHaveLength(12);
    expect(parseBackupWords(a)).toBe(a);
    expect(a).not.toBe(b);
  });

  it("derives the key at m/44'/60'/0'/0/0, like every wallet app", () => {
    expect(privateKeyToAddress(backupWordsPrivateKey(TEST_WORDS))).toBe(TEST_WORDS_ADDRESS);
  });

  it('accepts what people type: capitals, extra spaces, line breaks', () => {
    expect(
      parseBackupWords(`  Test test\ntest test test  test test test test test test JUNK `),
    ).toBe(TEST_WORDS);
  });

  it('refuses a wrong count, an unknown word and a bad checksum', () => {
    expect(() => parseBackupWords('test test test')).toThrow(BackupWordsError);
    expect(() => parseBackupWords(TEST_WORDS.replace('junk', 'jnuk'))).toThrow(BackupWordsError);
    expect(() => parseBackupWords(TEST_WORDS.replace('junk', 'test'))).toThrow(BackupWordsError);
    expect(() => backupWordsPrivateKey(TEST_WORDS.replace('junk', 'test'))).toThrow(
      BackupWordsError,
    );
  });
});

describe('helper and setup (spec §6.2)', () => {
  it('the helper depends on the words and the wallet, never on the chain', () => {
    const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
    expect(isAddress(helper)).toBe(true);
    expect(helperAddress(TEST_WORDS_ADDRESS, zeroAddress)).not.toBe(helper);
    expect(helperAddress(WALLET, WALLET)).not.toBe(helper);
  });

  it('the guardian is the helper alone, weight 1, threshold 1, 3 days (B1)', () => {
    const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
    const [guardians, weights, threshold, delay] = decodeAbiParameters(
      [{ type: 'address[]' }, { type: 'uint24[]' }, { type: 'uint24' }, { type: 'uint48' }],
      wordsValidatorData(helper),
    );
    expect(guardians).toEqual([helper]);
    expect(weights).toEqual([1]);
    expect(threshold).toBe(1);
    expect(delay).toBe(259_200);
  });

  it('setup = two installs from the wallet to itself, doRecovery as the only selector', () => {
    const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
    const [action, validator] = backupWordsSetupCalls(WALLET, helper);
    expect(action?.to).toBe(WALLET);
    expect(validator?.to).toBe(WALLET);
    const a = decodeFunctionData({ abi: KernelV3_3AccountAbi, data: action?.data ?? '0x' });
    expect(a.functionName).toBe('installModule');
    expect(a.args.slice(0, 2)).toEqual([3n, RECOVERY_ACTION]);
    const v = decodeFunctionData({ abi: KernelV3_3AccountAbi, data: validator?.data ?? '0x' });
    expect(v.args.slice(0, 2)).toEqual([1n, WEIGHTED_ECDSA_VALIDATOR]);
    expect(DO_RECOVERY_SELECTOR).toBe('0xac39fd0f');
  });
});

describe('recovery (spec §6.4)', () => {
  const laptop = makePasskey('laptop');

  it('nonce key: mode 0 ‖ type 1 ‖ validator ‖ 2-byte key', () => {
    expect(wordsNonceKey()).toBe((1n << 176n) | (BigInt(WEIGHTED_ECDSA_VALIDATOR) << 16n));
    expect(wordsNonceKey(7) - wordsNonceKey()).toBe(7n);
    expect(() => wordsNonceKey(0x10000)).toThrow();
  });

  it('recovery callData re-initialises the root with a safe list (A3)', () => {
    const data = wordsRecoveryCallData([laptop.guardian]);
    expect(slice(data, 0, 4)).toBe(DO_RECOVERY_SELECTOR);
    const [validator, validatorData] = decodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes' }],
      slice(data, 4),
    );
    expect(validator).toBe(WEIGHTED_VALIDATOR);
    expect(decodeValidatorData(validatorData).threshold).toBe(100);
    expect(() => wordsRecoveryCallData([])).toThrow(UnsafeGuardianSetError);
  });

  it('isWordsNonce: type 1 ‖ the words validator, any 2-byte key and mode (B2)', () => {
    expect(isWordsNonce(wordsNonceKey() << 64n)).toBe(true);
    expect(isWordsNonce((wordsNonceKey(7) << 64n) | 3n)).toBe(true);
    expect(isWordsNonce((wordsNonceKey(0xffff) << 64n) | 1n)).toBe(true);
    expect(isWordsNonce(((wordsNonceKey() | (1n << 184n)) << 64n) | 1n)).toBe(true);
    expect(isWordsNonce((ROOT_NONCE_KEY << 64n) | 9n)).toBe(false);
    expect(isWordsNonce(0n)).toBe(false);
    expect(isWordsNonce(((wordsNonceKey() ^ (1n << 16n)) << 64n) | 1n)).toBe(false);
    expect(isWordsNonce(((wordsNonceKey() ^ (3n << 176n)) << 64n) | 1n)).toBe(false); // type 0x02
  });

  it('decodes only recovery callData it would build itself', () => {
    const phone = makePasskey('phone');
    const data = wordsRecoveryCallData([phone.guardian, laptop.guardian]);
    expect(decodeWordsRecoveryCallData(data)).toEqual([phone.guardian, laptop.guardian]);
    // Trailing bytes, another validator, a threshold-0 list, another selector: refused.
    expect(() => decodeWordsRecoveryCallData(`${data}00`)).toThrow();
    const [, validatorData] = decodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes' }],
      slice(data, 4),
    );
    const doRecovery = (validator: Address, bytes: Hex) =>
      encodeFunctionData({
        abi: parseAbi(['function doRecovery(address validator, bytes data)']),
        functionName: 'doRecovery',
        args: [validator, bytes],
      });
    expect(decodeWordsRecoveryCallData(doRecovery(WEIGHTED_VALIDATOR, validatorData))).toHaveLength(
      2,
    );
    expect(() =>
      decodeWordsRecoveryCallData(doRecovery(WEIGHTED_ECDSA_VALIDATOR, validatorData)),
    ).toThrow(BackupWordsError);
    const thresholdZero = doRecovery(
      WEIGHTED_VALIDATOR,
      concat(['0x000000', slice(validatorData, 3)]),
    );
    expect(() => decodeWordsRecoveryCallData(thresholdZero)).toThrow(UnsafeGuardianSetError);
    expect(() =>
      decodeWordsRecoveryCallData(encodeExecute([approveRecoveryCall(ZERO_HASH, WALLET)])),
    ).toThrow();
  });

  it('the start is one execute of approve(hash, wallet); the stub is a bare 65-byte signature', () => {
    const hash = keccak256('0x01');
    expect(decodeExecute(startRecoveryCallData(hash, WALLET))).toEqual([
      approveRecoveryCall(hash, WALLET),
    ]);
    expect(HELPER_STUB_SIGNATURE).toMatch(/^0x[0-9a-f]{130}$/);
  });

  it('the proposal hash binds wallet, callData and nonce', () => {
    const callData = wordsRecoveryCallData([laptop.guardian]);
    const nonce = wordsNonceKey() << 64n;
    const hash = proposalHash({ wallet: WALLET, callData, nonce });
    expect(proposalHash({ wallet: WALLET, callData, nonce: nonce + 1n })).not.toBe(hash);
    expect(proposalHash({ wallet: zeroAddress, callData, nonce })).not.toBe(hash);
  });

  it('removing the words uninstalls the validation on the wallet', () => {
    const call = removeWordsCall(WALLET);
    expect(call.to).toBe(WALLET);
    expect(slice(call.data, 0, 4)).toBe(
      slice(keccak256(stringToHex('uninstallValidation(bytes21,bytes,bytes)')), 0, 4),
    );
  });
});

describe('readers', () => {
  const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
  const hex = z.custom<Hex>((v) => typeof v === 'string' && v.startsWith('0x'));

  function chain(
    storage: readonly [number, number, number, Address],
    status: number,
  ): PublicClient {
    return createPublicClient({
      transport: custom({
        request({ method, params }: { method: string; params: unknown }) {
          if (method === 'eth_chainId') return Promise.resolve('0x1');
          const [{ data }] = z
            .tuple([z.object({ data: hex })])
            .rest(z.unknown())
            .parse(params);
          const call = decodeFunctionData({ abi: weightedEcdsaValidatorAbi, data });
          if (call.functionName === 'weightedStorage')
            return Promise.resolve(
              encodeFunctionResult({
                abi: weightedEcdsaValidatorAbi,
                functionName: 'weightedStorage',
                result: storage,
              }),
            );
          return Promise.resolve(
            encodeFunctionResult({
              abi: weightedEcdsaValidatorAbi,
              functionName: 'proposalStatus',
              result: [status, 1_800_000_000],
            }),
          );
        },
      }),
    });
  }

  it('reads the helper only when the setup is exactly ours', async () => {
    expect(await readWordsGuardian(chain([1, 1, 259_200, helper], 0), WALLET)).toBe(helper);
    expect(await readWordsGuardian(chain([1, 1, 0, helper], 0), WALLET)).toBeNull();
    expect(await readWordsGuardian(chain([0, 0, 0, zeroAddress], 0), WALLET)).toBeNull();
  });

  it('reads a proposal state', async () => {
    const hash = keccak256('0x01');
    expect(await readProposal(chain([1, 1, 259_200, helper], 1), WALLET, hash)).toEqual({
      state: 'approved',
      validAfter: 1_800_000_000,
    });
    await expect(readProposal(chain([1, 1, 259_200, helper], 9), WALLET, hash)).rejects.toThrow();
  });
});

describe('M2: what counts as "the words were used" (V13 part 3)', () => {
  const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
  const configAbi = parseAbi([
    'function validationConfig(bytes21 vId) view returns ((uint32 nonce, address hook))',
  ]);
  const nonceAbi = parseAbi([
    'function getNonce(address sender, uint192 key) view returns (uint256)',
  ]);

  function chain(args: { code: Hex; configNonce: number; helperNonce: bigint }): PublicClient {
    return createPublicClient({
      transport: custom({
        request({ method, params }: { method: string; params: unknown }) {
          if (method === 'eth_chainId') return Promise.resolve('0x1');
          if (method === 'eth_getCode') return Promise.resolve(args.code);
          const [{ data }] = z
            .tuple([z.object({ data: z.custom<Hex>((v) => typeof v === 'string') })])
            .rest(z.unknown())
            .parse(params);
          if (data.startsWith(toSelector('getNonce(address,uint192)')))
            return Promise.resolve(
              encodeFunctionResult({
                abi: nonceAbi,
                functionName: 'getNonce',
                result: args.helperNonce,
              }),
            );
          return Promise.resolve(
            encodeFunctionResult({
              abi: configAbi,
              functionName: 'validationConfig',
              result: { nonce: args.configNonce, hook: zeroAddress },
            }),
          );
        },
      }),
    });
  }
  const toSelector = (sig: string): string => keccak256(stringToHex(sig)).slice(0, 10);

  it('the helper ran = its key-0 EntryPoint nonce is past 0', async () => {
    expect(
      await readHelperRan(chain({ code: '0x01', configNonce: 0, helperNonce: 0n }), helper),
    ).toBe(false);
    expect(
      await readHelperRan(chain({ code: '0x01', configNonce: 0, helperNonce: 1n }), helper),
    ).toBe(true);
  });

  it('the words were ever installed = Kernel kept a validationConfig nonce; never for a wallet without code', async () => {
    expect(
      await readWordsEverInstalled(chain({ code: '0x', configNonce: 3, helperNonce: 0n }), WALLET),
    ).toBe(false);
    expect(
      await readWordsEverInstalled(
        chain({ code: '0x01', configNonce: 0, helperNonce: 0n }),
        WALLET,
      ),
    ).toBe(false);
    expect(
      await readWordsEverInstalled(
        chain({ code: '0x01', configNonce: 2, helperNonce: 0n }),
        WALLET,
      ),
    ).toBe(true);
  });

  it('reads the words address back from exactly the helper factory data, and nothing else', () => {
    const data = helperFactoryData(TEST_WORDS_ADDRESS, WALLET);
    expect(helperWordsAddress(data, WALLET, helper)).toBe(TEST_WORDS_ADDRESS);
    const other = helperAddress(WALLET, WALLET);
    expect(helperWordsAddress(data, WALLET, other)).toBeNull(); // deploys another account
    expect(
      helperWordsAddress(helperFactoryData(TEST_WORDS_ADDRESS, TEST_WORDS_ADDRESS), WALLET, helper),
    ).toBeNull();
    expect(helperWordsAddress(`${data}00`, WALLET, helper)).toBeNull(); // trailing bytes
    expect(helperWordsAddress('0x1234', WALLET, helper)).toBeNull();
  });
});

describe('M6: the words wired as the setup left them (V13 part 4)', () => {
  const helper = helperAddress(TEST_WORDS_ADDRESS, WALLET);
  const wired = (wordsWiring?: Parameters<typeof fakeChain>[0][number]['wordsWiring']) =>
    fakeChain([
      {
        address: WALLET,
        threshold: 100,
        entries: [],
        wordsHelper: helper,
        ...(wordsWiring === undefined ? {} : { wordsWiring }),
      },
    ]);

  it('as the setup left them: nothing wrong', async () => {
    expect(await readWordsWiring(wired(), WALLET)).toBeNull();
  });

  it('names what a wallet-admin call broke, though weightedStorage still lists the helper', async () => {
    // `invalidateNonce(2)` past the words' install nonce 1: Kernel refuses every op the words sign.
    expect(await readWordsWiring(wired({ validNonceFrom: 2 }), WALLET)).toBe('nonce-invalidated');
    // `grantAccess(words, doRecovery, false)`.
    expect(await readWordsWiring(wired({ allowed: false }), WALLET)).toBe('not-allowed');
    // `uninstallModule(3, RecoveryAction, …)`.
    expect(
      await readWordsWiring(
        wired({ fallback: { hook: zeroAddress, target: zeroAddress, callType: '0x00' } }),
        WALLET,
      ),
    ).toBe('fallback-changed');
    // Another module as the fallback, or RecoveryAction open to anyone (hook "installed" instead of EntryPoint only).
    const other = getAddress('0x00000000000000000000000000000000000c0de0');
    const ONLY_EP = getAddress('0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF');
    expect(
      await readWordsWiring(
        wired({ fallback: { hook: ONLY_EP, target: other, callType: '0xff' } }),
        WALLET,
      ),
    ).toBe('fallback-changed');
    expect(
      await readWordsWiring(
        wired({
          fallback: {
            hook: getAddress('0x0000000000000000000000000000000000000001'),
            target: RECOVERY_ACTION,
            callType: '0xff',
          },
        }),
        WALLET,
      ),
    ).toBe('fallback-changed');
    expect(
      await readWordsWiring(
        wired({ fallback: { hook: ONLY_EP, target: RECOVERY_ACTION, callType: '0x00' } }),
        WALLET,
      ),
    ).toBe('fallback-changed');
    // A hook on the words' validation, or none installed.
    expect(await readWordsWiring(wired({ hook: other }), WALLET)).toBe('not-installed');
    expect(await readWordsWiring(wired({ hook: zeroAddress }), WALLET)).toBe('not-installed');
  });
});

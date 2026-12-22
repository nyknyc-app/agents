import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import type { Address, Hex } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { KernelV3_3AccountAbi, erc20Abi } from './abis.ts';
import { RECOVERY_ACTION, WEIGHTED_ECDSA_VALIDATOR } from './addresses.ts';
import {
  DO_RECOVERY_SELECTOR,
  MODULE_TYPE_FALLBACK,
  MODULE_TYPE_VALIDATOR,
  WORDS_VALIDATION_ID,
  approveRecoveryCall,
  backupWordsPrivateKey,
  backupWordsSetupCalls,
  helperAddress,
  readWordsHelper,
  removeWordsCall,
  renewWordsCall,
  vetoRecoveryCall,
  weightedEcdsaValidatorAbi,
} from './backup-words.ts';
import type { Call } from './calls.ts';
import { chainById } from './chains.ts';
import { decodeCall, decodeCalls, partnerRefusal } from './decode.ts';
import { fakeChain } from './test-support/fake-chain.ts';

const TEST_WORDS = 'test test test test test test test test test test test junk';
const wallet = getAddress('0x020e64c2aee92e1af9f8fb0dc626b0f38e2cd4ea');
const wordsAddress = privateKeyToAddress(backupWordsPrivateKey(TEST_WORDS));
const helper = helperAddress(wordsAddress, wallet);
const sepolia = chainById(11155111);
const ctx = { wallet, chain: sepolia, wordsHelper: helper };
const usdc = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238');
const hash: Hex = `0x${'ab'.repeat(32)}`;

/** `installModule(1, WeightedECDSAValidator, …)` with any settings, to show what the screen refuses. */
function wordsInstall(args: {
  readonly guardians: readonly Address[];
  readonly weights: readonly number[];
  readonly threshold: number;
  readonly delay: number;
  readonly selector?: Hex;
  readonly hook?: Address;
}): Call {
  const validatorData = encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint24[]' }, { type: 'uint24' }, { type: 'uint48' }],
    [args.guardians, args.weights, args.threshold, args.delay],
  );
  return {
    to: wallet,
    value: 0n,
    data: encodeFunctionData({
      abi: KernelV3_3AccountAbi,
      functionName: 'installModule',
      args: [
        MODULE_TYPE_VALIDATOR,
        WEIGHTED_ECDSA_VALIDATOR,
        concat([
          args.hook ?? zeroAddress,
          encodeAbiParameters(
            [{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' }],
            [validatorData, '0x', args.selector ?? DO_RECOVERY_SELECTOR],
          ),
        ]),
      ],
    }),
  };
}

const exactInstall = () =>
  wordsInstall({ guardians: [helper], weights: [1], threshold: 1, delay: 259_200 });

describe('backup-words calls on the approval screen (spec §6.3)', () => {
  it('the setup batch decodes as its two kinds, with the helper named', () => {
    expect(decodeCalls(backupWordsSetupCalls(wallet, helper), ctx)).toEqual([
      { kind: 'words-recovery-action' },
      { kind: 'words-setup', helper },
    ]);
    // the hand-built exact install is the same bytes
    expect(decodeCall(exactInstall(), ctx)).toEqual({ kind: 'words-setup', helper });
  });

  it('a setup with other settings is refused, never shown as a setup', () => {
    const variants = [
      wordsInstall({ guardians: [helper], weights: [1], threshold: 1, delay: 0 }),
      wordsInstall({ guardians: [helper], weights: [1], threshold: 1, delay: 60 }),
      wordsInstall({ guardians: [helper], weights: [2], threshold: 1, delay: 259_200 }),
      wordsInstall({
        guardians: [helper, wordsAddress],
        weights: [1, 1],
        threshold: 1,
        delay: 259_200,
      }),
      // any selector but doRecovery would let the words call it after 3 days (e.g. execute)
      wordsInstall({
        guardians: [helper],
        weights: [1],
        threshold: 1,
        delay: 259_200,
        selector: toFunctionSelector('execute(bytes32,bytes)'),
      }),
      wordsInstall({
        guardians: [helper],
        weights: [1],
        threshold: 1,
        delay: 259_200,
        hook: getAddress('0x000000000000000000000000000000000000beef'),
      }),
      { ...exactInstall(), value: 1n },
    ];
    for (const call of variants)
      expect(decodeCall(call, ctx)).toMatchObject({
        kind: 'refused',
        reason: 'installing a module can give the wallet away',
      });
  });

  it('RecoveryAction only with the only-EntryPoint hook and delegatecall, nothing else installs', () => {
    const install = (
      initData: Hex,
      type = MODULE_TYPE_FALLBACK,
      module = RECOVERY_ACTION,
    ): Call => ({
      to: wallet,
      value: 0n,
      data: encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'installModule',
        args: [type, module, initData],
      }),
    });
    const callType = (t: Hex) =>
      encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], [t, '0x']);
    // hook = address(1): anyone could call doRecovery
    const openHook = install(
      concat([
        DO_RECOVERY_SELECTOR,
        '0x0000000000000000000000000000000000000001',
        callType('0xff'),
      ]),
    );
    // call type 0x00 (call instead of delegatecall)
    const plainCall = install(concat([DO_RECOVERY_SELECTOR, zeroAddress, callType('0x00')]));
    const executor = install('0x', 2n, getAddress('0x000000000000000000000000000000000000e7ec'));
    for (const call of [openHook, plainCall, executor])
      expect(decodeCall(call, ctx).kind).toBe('refused');
  });

  it('veto and renew to a new helper decode; other validator calls are refused', () => {
    expect(decodeCall(vetoRecoveryCall(hash), ctx)).toEqual({ kind: 'words-veto', hash });
    // non-canonical (uppercase) calldata is never shown as a veto
    const upper = vetoRecoveryCall(hash);
    expect(decodeCall({ ...upper, data: `0x${upper.data.slice(2).toUpperCase()}` }, ctx).kind).toBe(
      'refused',
    );
    const newHelper = getAddress('0x00000000000000000000000000000000000a1b2c');
    expect(decodeCall(renewWordsCall(newHelper), ctx)).toEqual({
      kind: 'words-renew',
      helper: newHelper,
    });
    const renew = (guardians: Address[], weights: number[], threshold: number, delay: number) => ({
      to: WEIGHTED_ECDSA_VALIDATOR,
      value: 0n,
      data: encodeFunctionData({
        abi: weightedEcdsaValidatorAbi,
        functionName: 'renew',
        args: [guardians, weights, threshold, delay],
      }),
    });
    for (const call of [
      renew([newHelper], [1], 1, 0),
      renew([newHelper, wordsAddress], [1, 1], 1, 259_200),
      renew([], [], 1, 259_200),
      approveRecoveryCall(hash, wallet),
      { ...vetoRecoveryCall(hash), value: 1n },
      { to: WEIGHTED_ECDSA_VALIDATOR, value: 0n, data: '0x12345678' as Hex },
    ])
      expect(decodeCall(call, ctx).kind).toBe('refused');
  });

  it('removing the words: only the exact call; other validation ids are refused (M6)', () => {
    expect(decodeCall(removeWordsCall(wallet), ctx)).toEqual({ kind: 'words-remove' });
    const uninstall = (vId: Hex, deinit: Hex): Call => ({
      to: wallet,
      value: 0n,
      data: encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'uninstallValidation',
        args: [vId, deinit, '0x'],
      }),
    });
    expect(decodeCall(uninstall(WORDS_VALIDATION_ID, '0x01'), ctx).kind).toBe('refused');
    expect(
      decodeCall(
        uninstall(concat(['0x01', getAddress('0x845ADb2C711129d4f3966735eD98a9F09fC4cE57')]), '0x'),
        ctx,
      ),
    ).toMatchObject({ kind: 'refused' });
  });

  it('calls to RecoveryAction and to the helper are refused', () => {
    const doRecovery: Call = { to: RECOVERY_ACTION, value: 0n, data: DO_RECOVERY_SELECTOR };
    expect(decodeCall(doRecovery, ctx).kind).toBe('refused');
    const toHelper: Call = { to: helper, value: 0n, data: '0xdeadbeef' };
    expect(decodeCall(toHelper, ctx)).toMatchObject({ kind: 'refused', to: helper });
    expect(decodeCall({ to: helper, value: 1n, data: '0x' }, ctx).kind).toBe('refused');
    // without words on this chain the same address is just an unknown contract
    expect(decodeCall(toHelper, { wallet, chain: sepolia }).kind).toBe('unknown');
  });

  it('a partner can never ask for any of them, even hidden in a batch with a transfer', () => {
    const transfer: Call = {
      to: usdc,
      value: 0n,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [wallet, 1n] }),
    };
    const sneaky = [
      transfer,
      ...backupWordsSetupCalls(wallet, wordsAddress),
      vetoRecoveryCall(hash),
      removeWordsCall(wallet),
      renewWordsCall(wordsAddress),
    ];
    const refusals = decodeCalls(sneaky, ctx).map(partnerRefusal);
    expect(refusals[0]).toBeNull();
    for (const r of refusals.slice(1)) expect(r).toMatch(/only the NYKNYC app/);
  });
});

describe('readWordsHelper', () => {
  it('reads the guardian from the chain, null without words', async () => {
    const chain = fakeChain([
      { address: wallet, threshold: 100, entries: [], wordsHelper: helper },
    ]);
    expect(await readWordsHelper(chain, wallet)).toBe(helper);
    expect(await readWordsHelper(fakeChain([]), wallet)).toBeNull();
  });
});

import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  maxUint256,
  numberToHex,
} from 'viem';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  KernelV3_3AccountAbi,
  entryPointNonceAbi,
  erc20Abi,
  weightedValidatorAbi,
} from './abis.ts';
import { ENTRY_POINT, RECOVERY_ACTION, WEIGHTED_VALIDATOR } from './addresses.ts';
import { DO_RECOVERY_SELECTOR, WORDS_VALIDATION_ID } from './backup-words.ts';
import { renewCall } from './approvers.ts';
import { chainById } from './chains.ts';
import { decodeCall, partnerRefusal } from './decode.ts';
import { encodeGuardian } from './guardians.ts';
import { makePasskey } from './test-support/passkey.ts';

const wallet = getAddress('0x020e64c2aee92e1af9f8fb0dc626b0f38e2cd4ea');
const bob = getAddress('0x00000000000000000000000000000000000b0b0b');
const ethereum = chainById(1);
const usdc = getAddress('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
const ctx = { wallet, chain: ethereum };
const phone = makePasskey('phone').guardian;

const erc20 = (data: `0x${string}`, to = usdc) => decodeCall({ to, value: 0n, data }, ctx);

describe('decodeCall: what the approval screen shows (T1)', () => {
  it('ETH transfer', () => {
    expect(decodeCall({ to: bob, value: 5n, data: '0x' }, ctx)).toEqual({
      kind: 'native-transfer',
      to: bob,
      value: 5n,
      symbol: 'ETH',
    });
  });

  it('known token transfer with symbol and decimals', () => {
    const decoded = erc20(
      encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [bob, 1_000_000n] }),
    );
    expect(decoded).toEqual({
      kind: 'token-transfer',
      token: { address: usdc, symbol: 'USDC', decimals: 6 },
      to: bob,
      amount: 1_000_000n,
    });
  });

  it('unknown token: no symbol, no decimals (the screen shows the address and the raw amount)', () => {
    const other = getAddress('0x00000000000000000000000000000000000c0c0c');
    const decoded = erc20(
      encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [bob, 7n] }),
      other,
    );
    expect(decoded).toMatchObject({
      kind: 'token-transfer',
      token: { address: other, symbol: null, decimals: null },
    });
  });

  it('approve: exact vs unlimited (A4)', () => {
    expect(
      erc20(encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [bob, 5n] })),
    ).toMatchObject({ kind: 'token-approve', unlimited: false });
    expect(
      erc20(
        encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [bob, maxUint256] }),
      ),
    ).toMatchObject({ kind: 'token-approve', unlimited: true });
  });

  it('transferFrom', () => {
    expect(
      erc20(
        encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transferFrom',
          args: [wallet, bob, 3n],
        }),
      ),
    ).toMatchObject({
      kind: 'token-transfer-from',
      from: wallet,
      to: bob,
      amount: 3n,
    });
  });

  it('a safe renew shows the new approvers', () => {
    expect(decodeCall(renewCall([phone]), ctx)).toEqual({
      kind: 'change-approvers',
      approvers: [phone],
    });
  });

  it('a renew with threshold 0 is refused (A3)', () => {
    const data = concat([
      numberToHex(0, { size: 3 }),
      numberToHex(0, { size: 6 }),
      encodeAbiParameters(
        [{ type: 'bytes[]' }],
        [[encodeGuardian({ guardian: phone, weight: 100 })]],
      ),
    ]);
    const decoded = decodeCall(
      {
        to: WEIGHTED_VALIDATOR,
        value: 0n,
        data: encodeFunctionData({
          abi: weightedValidatorAbi,
          functionName: 'renew',
          args: [data],
        }),
      },
      ctx,
    );
    expect(decoded.kind).toBe('refused');
    expect(partnerRefusal(decoded)).toMatch(/A3/);
  });

  it('M6: every other call to the wallet itself is refused, for the app too; partners never change approvers', () => {
    const self = (data: Hex) => decodeCall({ to: wallet, value: 0n, data }, ctx);
    const admin = [
      encodeFunctionData({ abi: KernelV3_3AccountAbi, functionName: 'invalidateNonce', args: [5] }),
      encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'grantAccess',
        args: [WORDS_VALIDATION_ID, DO_RECOVERY_SELECTOR, false],
      }),
      encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'uninstallModule',
        args: [3n, RECOVERY_ACTION, DO_RECOVERY_SELECTOR],
      }),
      encodeFunctionData({ abi: KernelV3_3AccountAbi, functionName: 'upgradeTo', args: [bob] }),
    ];
    for (const data of admin) {
      const decoded = self(data);
      expect(decoded.kind).toBe('refused');
      expect(partnerRefusal(decoded)).toMatch(/NYKNYC never signs/);
    }
    expect(partnerRefusal(decodeCall(renewCall([phone]), ctx))).not.toBeNull();
    expect(self('0x12345678').kind).toBe('refused');
  });

  it('anything else is an unknown call with its value and selector', () => {
    const decoded = decodeCall({ to: bob, value: 9n, data: '0xdeadbeef00' }, ctx);
    expect(decoded).toEqual({ kind: 'unknown', to: bob, value: 9n, selector: '0xdeadbeef' });
    expect(partnerRefusal(decoded)).toBeNull();
    // an ERC-20 selector with ETH attached is not shown as a token call
    expect(
      decodeCall(
        {
          to: usdc,
          value: 1n,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [bob, 1n] }),
        },
        ctx,
      ).kind,
    ).toBe('unknown');
  });

  it('partners may not call the EntryPoint: its nonces and deposit belong to the wallet (V13 finding 4)', () => {
    // `incrementNonce(key)` on the backup-words key would make a pending recovery's completion impossible (its nonce
    // is fixed in the proposal); `withdrawTo` takes the wallet's deposit.
    const bump = decodeCall(
      {
        to: ENTRY_POINT,
        value: 0n,
        data: concat(['0x0bd28e3b', numberToHex(1n << 64n, { size: 24 })]),
      },
      ctx,
    );
    expect(bump.kind).toBe('refused');
    expect(partnerRefusal(bump)).not.toBeNull();
    const read = decodeCall(
      {
        to: ENTRY_POINT,
        value: 0n,
        data: encodeFunctionData({
          abi: entryPointNonceAbi,
          functionName: 'getNonce',
          args: [wallet, 0n],
        }),
      },
      ctx,
    );
    expect(read.kind).toBe('refused');
    // Ether sent to it is a deposit for someone: refused too.
    expect(decodeCall({ to: ENTRY_POINT, value: 1n, data: '0x' }, ctx).kind).toBe('refused');
  });
});

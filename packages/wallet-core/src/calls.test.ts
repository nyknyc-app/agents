import { encodeCallDataEpV07 } from '@zerodev/sdk';
import { encodeFunctionData, getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { KernelV3_3AccountAbi } from './abis.ts';
import { MODE_BATCH, MODE_SINGLE, decodeExecute, encodeExecute } from './calls.ts';
import type { Call } from './calls.ts';

const a: Call = {
  to: getAddress('0x00000000000000000000000000000000000000aa'),
  value: 5n,
  data: '0x',
};
const b: Call = {
  to: getAddress('0x00000000000000000000000000000000000000bb'),
  value: 0n,
  data: '0xa9059cbb0001',
};

describe('Kernel execute calldata', () => {
  it('one call = single mode, several = batch mode', () => {
    expect(encodeExecute([a]).slice(10, 74)).toBe(MODE_SINGLE.slice(2));
    expect(encodeExecute([a, b]).slice(10, 74)).toBe(MODE_BATCH.slice(2));
  });

  it('matches the ZeroDev SDK encoder byte for byte', async () => {
    expect(encodeExecute([b])).toBe(await encodeCallDataEpV07([b]));
    expect(encodeExecute([a, b])).toBe(await encodeCallDataEpV07([a, b]));
  });

  it('decodes back to the same calls', () => {
    expect(decodeExecute(encodeExecute([a]))).toEqual([a]);
    expect(decodeExecute(encodeExecute([b]))).toEqual([b]);
    expect(decodeExecute(encodeExecute([a, b]))).toEqual([a, b]);
  });

  it('refuses no calls', () => {
    expect(() => encodeExecute([])).toThrow();
  });

  it('refuses other functions, other modes and non-canonical bytes', () => {
    const tryMode = `0x0001${'00'.repeat(30)}` as const; // exec type "try": failures don't revert
    expect(() =>
      decodeExecute(
        encodeFunctionData({
          abi: KernelV3_3AccountAbi,
          functionName: 'execute',
          args: [tryMode, '0x'],
        }),
      ),
    ).toThrow(/unsupported execution mode/);
    const delegate = `0xff${'00'.repeat(31)}` as const;
    expect(() =>
      decodeExecute(
        encodeFunctionData({
          abi: KernelV3_3AccountAbi,
          functionName: 'execute',
          args: [delegate, '0x'],
        }),
      ),
    ).toThrow(/unsupported/);
    expect(() =>
      decodeExecute(
        encodeFunctionData({
          abi: KernelV3_3AccountAbi,
          functionName: 'invalidateNonce',
          args: [1],
        }),
      ),
    ).toThrow(/not execute/);
    expect(() => decodeExecute(`${encodeExecute([a, b])}00`)).toThrow();
  });
});

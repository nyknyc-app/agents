import { hashTypedData, parseErc6492Signature } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  erc1271Signature,
  erc6492Signature,
  kernelWrappedHash,
  validatorSignature,
} from './signatures.ts';

const wallet = '0x020E64C2AeE92E1af9f8fB0dC626b0f38E2cd4eA';
const hash = '0x1111111111111111111111111111111111111111111111111111111111111111';

describe('signature wrappers (spec §1.2, §3)', () => {
  it('wraps the hash in Kernel 0.3.3 domain with the real chain id', () => {
    expect(kernelWrappedHash({ wallet, chainId: 1, hash })).toBe(
      hashTypedData({
        domain: { name: 'Kernel', version: '0.3.3', chainId: 1, verifyingContract: wallet },
        types: { Kernel: [{ name: 'hash', type: 'bytes32' }] },
        primaryType: 'Kernel',
        message: { hash },
      }),
    );
    expect(kernelWrappedHash({ wallet, chainId: 1, hash })).not.toBe(
      kernelWrappedHash({ wallet, chainId: 8453, hash }),
    );
  });

  it('never makes a replayable (chainId 0) signature hash (A5)', () => {
    expect(() => kernelWrappedHash({ wallet, chainId: 0, hash })).toThrow(/A5/);
    expect(() => kernelWrappedHash({ wallet, chainId: -1, hash })).toThrow(/A5/);
  });

  it('1271 = 0x00 (root validator) ‖ the signature list', () => {
    expect(erc1271Signature('0xabcd')).toBe('0x00abcd');
  });

  it('6492 wraps factory + data + signature and ends with the magic bytes', () => {
    const sig = erc6492Signature({ factory: wallet, factoryData: '0x1234', signature: '0x00abcd' });
    expect(sig.endsWith('6492'.repeat(16))).toBe(true);
    expect(parseErc6492Signature(sig)).toEqual({
      address: wallet,
      data: '0x1234',
      signature: '0x00abcd',
    });
  });

  it('refuses a guardian index outside one byte', () => {
    expect(() => validatorSignature(256, '0x')).toThrow();
    expect(() => validatorSignature(-1, '0x')).toThrow();
  });
});

import { isAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { FACTORY_STAKER } from './addresses.ts';
import { makePasskey } from './test-support/passkey.ts';
import { createWallet, factoryData, walletAddress } from './wallet.ts';
import { walletSalt } from './salt.ts';

const phone = makePasskey('phone').guardian;

describe('createWallet (spec §1.1)', () => {
  it('gives the address the real KernelFactory computed in the fork tests (WalletUserOp.t.sol)', () => {
    const wallet = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: phone });
    expect(wallet.address).toBe('0x020E64C2AeE92E1af9f8fB0dC626b0f38E2cd4eA');
    expect(wallet.factory).toBe(FACTORY_STAKER);
    expect(wallet.initialGuardians).toEqual([phone]);
  });

  it('another account, wallet index or first passkey gives another address', () => {
    const base = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: phone }).address;
    const others = [
      createWallet({ accountId: 2n, walletIndex: 0, firstPasskey: phone }).address,
      createWallet({ accountId: 1n, walletIndex: 1, firstPasskey: phone }).address,
      createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: makePasskey('laptop').guardian })
        .address,
    ];
    for (const other of others) {
      expect(isAddress(other)).toBe(true);
      expect(other).not.toBe(base);
    }
  });

  it('never builds a wallet without a guardian (A3)', () => {
    expect(() => walletAddress([], walletSalt(1n, 0))).toThrow(/A3/);
    expect(() => factoryData([], walletSalt(1n, 0))).toThrow(/A3/);
  });
});

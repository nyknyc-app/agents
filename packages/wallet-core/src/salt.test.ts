import { encodeAbiParameters, keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { accountIdToUint, agentWalletSalt, walletSalt } from './salt.ts';

describe('walletSalt (spec §1.1)', () => {
  it('is the fork tests salt for account 1, wallet 0', () => {
    expect(walletSalt(1n, 0)).toBe(
      keccak256(
        encodeAbiParameters(
          [{ type: 'string' }, { type: 'uint256' }, { type: 'uint256' }],
          ['nyknyc.v2', 1n, 0n],
        ),
      ),
    );
  });

  it('changes with the wallet index (room for a second wallet, N18)', () => {
    expect(walletSalt(1n, 1)).not.toBe(walletSalt(1n, 0));
  });

  it('refuses a negative or fractional index', () => {
    expect(() => walletSalt(1n, -1)).toThrow();
    expect(() => walletSalt(1n, 0.5)).toThrow();
  });

  it('takes the account UUID as a 128-bit number', () => {
    expect(accountIdToUint('0196f8a2-7c3e-7b1a-9d4e-1f2a3b4c5d6e')).toBe(
      0x0196f8a27c3e7b1a9d4e1f2a3b4c5d6en,
    );
    expect(() => accountIdToUint('42')).toThrow();
    expect(() => accountIdToUint('0196f8a2-7c3e-7b1a-9d4e-1f2a3b4c5d6')).toThrow();
  });
});

describe('agentWalletSalt (spec §14.3)', () => {
  it('is keccak256(abi.encode("nyknyc.v2.agent", agentId)) and differs from every main-wallet salt', () => {
    const id = accountIdToUint('00000000-0000-4000-8000-000000000001');
    expect(agentWalletSalt(id)).toBe(
      keccak256(
        encodeAbiParameters([{ type: 'string' }, { type: 'uint256' }], ['nyknyc.v2.agent', id]),
      ),
    );
    expect(agentWalletSalt(id)).not.toBe(walletSalt(id, 0));
  });

  it('refuses a value that is not a 128-bit UUID value', () => {
    expect(() => agentWalletSalt(-1n)).toThrow();
    expect(() => agentWalletSalt(1n << 128n)).toThrow();
  });
});

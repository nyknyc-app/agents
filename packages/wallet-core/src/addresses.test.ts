import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ECDSA_VALIDATOR,
  ENTRY_POINT,
  FACTORY_STAKER,
  KERNEL_FACTORY,
  KERNEL_IMPLEMENTATION,
  KERNEL_PROXY_INIT_CODE_HASH,
  RECOVERY_ACTION,
  WEIGHTED_ECDSA_VALIDATOR,
  WEIGHTED_VALIDATOR,
} from './addresses.ts';

const forkAddresses = readFileSync(
  new URL('../../../contracts/test/fork/lib/Addresses.sol', import.meta.url),
  'utf8',
);

function solidityConstant(name: string): string {
  const match = new RegExp(`${name} = (0x[0-9a-fA-F]{40})`).exec(forkAddresses);
  if (match?.[1] === undefined) throw new Error(`${name} not found in Addresses.sol`);
  return getAddress(match[1]);
}

describe('addresses (spec §1, checked on-chain in V1 and by the V4 fork tests)', () => {
  it('match the fork tests one by one', () => {
    expect(ENTRY_POINT).toBe(solidityConstant('ENTRY_POINT'));
    expect(KERNEL_IMPLEMENTATION).toBe(solidityConstant('KERNEL_IMPLEMENTATION'));
    expect(KERNEL_FACTORY).toBe(solidityConstant('KERNEL_FACTORY'));
    expect(FACTORY_STAKER).toBe(solidityConstant('FACTORY_STAKER'));
    expect(WEIGHTED_VALIDATOR).toBe(solidityConstant('WEIGHTED_VALIDATOR'));
    expect(ECDSA_VALIDATOR).toBe(solidityConstant('ECDSA_VALIDATOR'));
    expect(WEIGHTED_ECDSA_VALIDATOR).toBe(solidityConstant('WEIGHTED_ECDSA_VALIDATOR'));
    expect(RECOVERY_ACTION).toBe(solidityConstant('RECOVERY_ACTION'));
  });

  it('pins the Kernel 3.3 proxy init code hash taken from the SDK', () => {
    // A different hash would move every address; wallet.test.ts checks it against the factory's own answer.
    expect(KERNEL_PROXY_INIT_CODE_HASH).toBe(
      '0xc452397f1e7518f8cea0566ac057e243bb1643f6298aba8eec8cdee78ee3b3dd',
    );
  });
});

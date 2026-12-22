import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildVectors } from './vectors.ts';

// The fixture is also checked by contracts/test/WalletVectors.t.sol against the fork tests' WalletEncoding.sol.
const fixture: unknown = JSON.parse(
  readFileSync(
    new URL('../../../../contracts/test/fixtures/wallet-vectors.json', import.meta.url),
    'utf8',
  ),
);

describe('wallet-vectors.json (bytes shared with the Solidity reference)', () => {
  it('wallet-core still produces every byte of the fixture', async () => {
    expect(JSON.parse(JSON.stringify(await buildVectors()))).toEqual(fixture);
  });

  it('the fixture wallet is the address the real KernelFactory returned in the fork tests', async () => {
    expect((await buildVectors()).wallet.address).toBe(
      '0x020E64C2AeE92E1af9f8fB0dC626b0f38E2cd4eA',
    );
  });
});

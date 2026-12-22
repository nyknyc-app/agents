import { decodeFunctionData } from 'viem';
import { describe, expect, it } from 'vitest';
import { weightedValidatorAbi } from './abis.ts';
import { WEIGHTED_VALIDATOR } from './addresses.ts';
import {
  addApproverCall,
  readGuardians,
  readWalletOnChain,
  removeApproverCall,
  renewCall,
} from './approvers.ts';
import { sameGuardian } from './guardians.ts';
import { fakeChain } from './test-support/fake-chain.ts';
import { laggingChain } from './test-support/lagging-chain.ts';
import { readNonce } from './user-op.ts';
import { makePasskey } from './test-support/passkey.ts';
import { decodeValidatorData } from './validator-data.ts';
import { createWallet } from './wallet.ts';

const phone = makePasskey('phone').guardian;
const laptop = makePasskey('laptop').guardian;
const tablet = makePasskey('tablet').guardian;
const deployment = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: phone });

function renewList(data: `0x${string}`) {
  const call = decodeFunctionData({ abi: weightedValidatorAbi, data });
  if (call.functionName !== 'renew') throw new Error('not renew');
  return decodeValidatorData(call.args[0]).entries.map((e) => e.guardian);
}

describe('approvers (spec §1.3)', () => {
  it('reads the list from the chain, in on-chain order', async () => {
    const client = fakeChain([
      {
        address: deployment.address,
        threshold: 100,
        entries: [
          { guardian: laptop, weight: 100 },
          { guardian: phone, weight: 100 },
        ],
      },
    ]);
    const { wallet, guardians } = await readWalletOnChain(client, deployment);
    expect(wallet.deployed).toBe(true);
    expect(guardians.map((g) => [laptop, phone].findIndex((x) => sameGuardian(x, g)))).toEqual([
      0, 1,
    ]);
  });

  it('uses the ORIGINAL guardians where the wallet is not deployed yet (A1)', async () => {
    const { wallet, guardians } = await readWalletOnChain(fakeChain([]), deployment);
    expect(wallet.deployed).toBe(false);
    expect(guardians).toEqual([phone]);
  });

  it('stops if the chain holds an unsafe set (threshold 0)', async () => {
    const client = fakeChain([
      { address: deployment.address, threshold: 0, entries: [{ guardian: phone, weight: 100 }] },
    ]);
    await expect(readGuardians(client, { deployment, deployed: true })).rejects.toThrow(/A3/);
  });

  it('adds a key after the current ones (existing indexes stay)', () => {
    const call = addApproverCall([phone, laptop], tablet);
    expect(call.to).toBe(WEIGHTED_VALIDATOR);
    expect(call.value).toBe(0n);
    expect(renewList(call.data)).toEqual([phone, laptop, tablet]);
    expect(() => addApproverCall([phone], phone)).toThrow(/already/);
  });

  it('removes a key, but never the last one (A3)', () => {
    expect(renewList(removeApproverCall([phone, laptop], phone).data)).toEqual([laptop]);
    expect(() => removeApproverCall([phone], phone)).toThrow(/A3/);
    expect(() => removeApproverCall([phone], laptop)).toThrow(/not an approver/);
    expect(() => renewCall([])).toThrow(/A3/);
  });

  // V13 finding 1: a load-balanced RPC answers each request from a backend of its choice, some a block or two behind
  // (V12 part 2). Block 10: the lost phone and the laptop; block 11: the lost phone removed (nonce 4 → 5).
  const lostPhone = makePasskey('lost phone').guardian;
  const removalBlocks = new Map([
    [
      10n,
      [
        {
          address: deployment.address,
          threshold: 100,
          nonce: 4n,
          entries: [
            { guardian: lostPhone, weight: 100 },
            { guardian: laptop, weight: 100 },
          ],
        },
      ],
    ],
    [
      11n,
      [
        {
          address: deployment.address,
          threshold: 100,
          nonce: 5n,
          entries: [{ guardian: laptop, weight: 100 }],
        },
      ],
    ],
  ]);
  const removal = laggingChain({ blocks: removalBlocks, latest: [11n, 10n, 10n] });

  it('reads the whole list at one block, never a mix of two (V13 finding 1)', async () => {
    // Unpinned, the length came from block 11 and the entry from block 10: [lost phone], the removed key back alone.
    const { guardians, blockNumber } = await readWalletOnChain(removal.client, deployment);
    expect(blockNumber).toBe(removal.answeredFrom[0]);
    expect(new Set(removal.answeredFrom)).toEqual(new Set([blockNumber]));
    const expected = blockNumber === 11n ? [laptop] : [lostPhone, laptop];
    expect(guardians).toEqual(expected);
  });

  it('reads the nonce at the block the list was read at, so a stale list means a used nonce (V13 finding 1)', async () => {
    const stale = laggingChain({ blocks: removalBlocks, latest: [10n, 11n] });
    const { guardians, blockNumber } = await readWalletOnChain(stale.client, deployment);
    expect(blockNumber).toBe(10n);
    expect(guardians).toEqual([lostPhone, laptop]);
    // The op built on that list carries nonce 4, which the removal already used: the EntryPoint refuses it (AA25).
    expect(await readNonce(stale.client, deployment.address, blockNumber)).toBe(4n);
  });
});

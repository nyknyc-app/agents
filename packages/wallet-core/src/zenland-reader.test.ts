import { encodeFunctionData, getAddress, isAddressEqual, keccak256, toHex } from 'viem';
import type { Address } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  ZENLAND_ROLE_OFFER,
  ZENLAND_ROLE_ORDER,
  predictedKey,
  zenlandEscrowAbi,
  zenlandFactory,
  zenlandFactoryAbi,
} from './zenland.ts';
import { readZenlandFacts } from './zenland-reader.ts';

const factory =
  zenlandFactory(11_155_111) ?? getAddress('0x0000000000000000000000000000000000000001');
const wallet = getAddress('0x020e64c2aee92e1af9f8fb0dc626b0f38e2cd4ea');
const seller = getAddress('0x0000000000000000000000000000000000005e11');
const escrow = getAddress('0x000000000000000000000000000000000000e5c0');
const stranger = getAddress('0x000000000000000000000000000000000000bad0');
const usdc = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238');
const zero: Address = '0x0000000000000000000000000000000000000000';
const salt = keccak256(toHex('salt'));

type Read = { address: Address; functionName: string; args?: readonly unknown[] };

/** A chain where `escrow` is a Zenland escrow and `stranger` answers the same views but isn't one. */
function fakeChain(opts: { failPredict?: boolean } = {}) {
  const reads: Read[] = [];
  const escrowViews: Record<string, unknown> = {
    token: usdc,
    buyer: wallet,
    seller,
    agent: zero,
    amount: 5n,
    state: 2,
  };
  return {
    reads,
    client: {
      readContract: (r: Read) => {
        reads.push(r);
        if (isAddressEqual(r.address, factory)) {
          if (r.functionName === 'isEscrow')
            return Promise.resolve(isAddressEqual(r.args?.[0] as Address, escrow));
          if (r.functionName === 'predictEscrow')
            return opts.failPredict === true
              ? Promise.reject(new Error('rpc down'))
              : Promise.resolve(escrow);
        }
        if (isAddressEqual(r.address, escrow) || isAddressEqual(r.address, stranger))
          return Promise.resolve(escrowViews[r.functionName]);
        return Promise.reject(new Error(`unexpected read ${r.functionName}`));
      },
    } as unknown as Parameters<typeof readZenlandFacts>[0]['client'],
  };
}

const accept = {
  to: factory,
  value: 0n,
  data: encodeFunctionData({
    abi: zenlandFactoryAbi,
    functionName: 'acceptOffer',
    args: [
      {
        seller,
        buyer: zero,
        token: usdc,
        amount: 5n,
        agent: zero,
        agentAssignmentFeeBps: 0n,
        agentDisputeFeeBps: 0n,
        buyerProtectionTime: 86_400n,
        termsHash: salt,
        title: 't',
        salt,
        validUntil: 9n,
        version: 2n,
        openMarket: false,
      },
      '0x01',
    ],
  }),
};
const release = (to: Address) => ({
  to,
  value: 0n,
  data: encodeFunctionData({ abi: zenlandEscrowAbi, functionName: 'release' }),
});

describe('readZenlandFacts: what the chain says about the Zenland calls', () => {
  it("predicts an offer's escrow and reads a confirmed escrow; a look-alike is never read as one", async () => {
    const chain = fakeChain();
    const facts = await readZenlandFacts({
      client: chain.client,
      chainId: 11_155_111,
      wallet,
      calls: [accept, release(escrow), release(stranger)],
    });
    expect(facts.predicted.get(predictedKey(ZENLAND_ROLE_OFFER, salt, seller, 2n))).toBe(escrow);
    expect([...facts.escrows.keys()]).toEqual([escrow.toLowerCase()]);
    expect(facts.escrows.get(escrow.toLowerCase())).toEqual({
      token: usdc,
      amount: 5n,
      buyer: wallet,
      seller,
      agent: zero,
      state: 'fulfilled',
    });
    // The stranger was asked about only through the factory.
    expect(chain.reads.filter((r) => isAddressEqual(r.address, stranger))).toEqual([]);
  });

  it("predicts an order's escrow for the wallet", async () => {
    const order = {
      salt,
      seller: zero,
      token: usdc,
      amount: 5n,
      agent: zero,
      agentAssignmentFeeBps: 0n,
      agentDisputeFeeBps: 0n,
      buyerProtectionTime: 86_400n,
      termsHash: salt,
      title: 't',
      version: 2n,
      expectedEscrow: zero,
      openMarket: true,
    } as const;
    const data = encodeFunctionData({
      abi: zenlandFactoryAbi,
      functionName: 'createOrder',
      args: [order, 'text'],
    });
    const facts = await readZenlandFacts({
      client: fakeChain().client,
      chainId: 11_155_111,
      wallet,
      calls: [{ to: factory, value: 0n, data }],
    });
    expect(facts.predicted.get(predictedKey(ZENLAND_ROLE_ORDER, salt, wallet, 2n))).toBe(escrow);
  });

  it('a failed read leaves the entry out (shown as "not read"), never a guess', async () => {
    const facts = await readZenlandFacts({
      client: fakeChain({ failPredict: true }).client,
      chainId: 11_155_111,
      wallet,
      calls: [accept],
    });
    expect(facts.predicted.size).toBe(0);
  });

  it('nothing read on a chain without a Zenland factory', async () => {
    const chain = fakeChain();
    const facts = await readZenlandFacts({
      client: chain.client,
      chainId: 1,
      wallet,
      calls: [accept, release(escrow)],
    });
    expect(facts.escrows.size + facts.predicted.size).toBe(0);
    expect(chain.reads).toEqual([]);
  });
});

import {
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  toFunctionSelector,
  toHex,
} from 'viem';
import type { Address } from 'viem';
import { describe, expect, it } from 'vitest';
import { erc20Abi } from './abis.ts';
import { approveThenCall } from './allowances.ts';
import { chainById } from './chains.ts';
import { decodeCall, decodeCalls, partnerRefusal } from './decode.ts';
import {
  ZENLAND_ROLE_OFFER,
  ZENLAND_ROLE_ORDER,
  ZENLAND_STRUCTS,
  predictedKey,
  zenlandEscrowAbi,
  zenlandFactory,
  zenlandFactoryAbi,
} from './zenland.ts';
import { decodeZenlandFactoryCall } from './zenland-factory-call.ts';
import type { ZenlandFacts } from './zenland.ts';

const sepolia = chainById(11_155_111);
const factoryOrNull = zenlandFactory(11_155_111);
if (factoryOrNull === null) throw new Error('no Sepolia factory');
const factory = factoryOrNull;
const wallet = getAddress('0x020e64c2aee92e1af9f8fb0dc626b0f38e2cd4ea');
const seller = getAddress('0x0000000000000000000000000000000000005e11');
const escrow = getAddress('0x000000000000000000000000000000000000e5c0');
const lookalike = getAddress('0x000000000000000000000000000000000000bad0');
const usdc = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238');
const zero: Address = '0x0000000000000000000000000000000000000000';
const salt = keccak256(toHex('salt'));

const offer = {
  seller,
  buyer: zero,
  token: usdc,
  amount: 1_200_000_000n,
  agent: zero,
  agentAssignmentFeeBps: 0n,
  agentDisputeFeeBps: 0n,
  buyerProtectionTime: 604_800n,
  termsHash: keccak256(toHex('terms')),
  title: 'Logo design',
  salt,
  validUntil: 2_000_000_000n,
  version: 2n,
  openMarket: false,
} as const;
const order = {
  salt,
  seller: zero,
  token: usdc,
  amount: 150_000_000n,
  agent: zero,
  agentAssignmentFeeBps: 0n,
  agentDisputeFeeBps: 0n,
  buyerProtectionTime: 604_800n,
  termsHash: keccak256(toHex('terms')),
  title: 'Translate 3 pages',
  version: 2n,
  expectedEscrow: zero,
  openMarket: true,
} as const;

const acceptData = encodeFunctionData({
  abi: zenlandFactoryAbi,
  functionName: 'acceptOffer',
  args: [offer, '0x1234'],
});
const facts: ZenlandFacts = {
  escrows: new Map([
    [
      escrow.toLowerCase(),
      { token: usdc, amount: 1_200_000_000n, buyer: wallet, seller, agent: zero, state: 'active' },
    ],
  ]),
  predicted: new Map([
    [predictedKey(ZENLAND_ROLE_OFFER, salt, seller, 2n), escrow],
    [predictedKey(ZENLAND_ROLE_ORDER, salt, wallet, 2n), escrow],
  ]),
};
const ctx = { wallet, chain: sepolia, zenland: facts };

describe('Zenland calls on the approval screen (spec §2, T1)', () => {
  it('Pay = approve exact → acceptOffer → approve 0: the spender named Zenland, the offer and its escrow', () => {
    const calls = approveThenCall({
      token: usdc,
      spender: factory,
      amount: 1_224_000_000n,
      call: { to: factory, value: 0n, data: acceptData },
    });
    const decoded = decodeCalls(calls, ctx);
    expect(decoded.map((d) => d.kind)).toEqual([
      'token-approve',
      'zenland-accept-offer',
      'token-approve',
    ]);
    expect(decoded[0]).toMatchObject({ spenderName: 'Zenland', amount: 1_224_000_000n });
    expect(decoded[1]).toEqual({
      kind: 'zenland-accept-offer',
      factory,
      offer,
      token: { address: usdc, symbol: 'USDC', decimals: 6 },
      escrow,
    });
    expect(decoded.map(partnerRefusal)).toEqual([null, null, null]);
  });

  it('the escrow address is "not read" (null) without the chain facts', () => {
    expect(
      decodeCall({ to: factory, value: 0n, data: acceptData }, { wallet, chain: sepolia }),
    ).toMatchObject({ kind: 'zenland-accept-offer', escrow: null });
  });

  it('an order: its escrow is predicted for this wallet as the creator', () => {
    const data = encodeFunctionData({
      abi: zenlandFactoryAbi,
      functionName: 'createOrder',
      args: [order, 'Translate 3 pages from English to German.'],
    });
    expect(decodeCall({ to: factory, value: 0n, data }, ctx)).toEqual({
      kind: 'zenland-create-order',
      factory,
      order,
      termsText: 'Translate 3 pages from English to German.',
      token: { address: usdc, symbol: 'USDC', decimals: 6 },
      escrow,
    });
  });

  it('publish, approve and revoke an offer', () => {
    const publish = encodeFunctionData({
      abi: zenlandFactoryAbi,
      functionName: 'publishOffer',
      args: [{ ...offer, openMarket: true }, '0x', 'A logo in 3 days.'],
    });
    expect(decodeCall({ to: factory, value: 0n, data: publish }, ctx)).toMatchObject({
      kind: 'zenland-publish-offer',
      offer: { title: 'Logo design', openMarket: true },
      termsText: 'A logo in 3 days.',
    });
    const hash = keccak256(toHex('offer'));
    for (const fn of ['approveOffer', 'revokeOffer'] as const) {
      const data = encodeFunctionData({ abi: zenlandFactoryAbi, functionName: fn, args: [hash] });
      expect(decodeCall({ to: factory, value: 0n, data }, ctx)).toEqual({
        kind: 'zenland-offer-status',
        factory,
        action: fn === 'approveOffer' ? 'approve' : 'revoke',
        offerHash: hash,
      });
    }
  });

  it('permit paths are refused (NYKNYC pays with an exact approval, A4)', () => {
    const permit = { deadline: 1n, v: 27, r: salt, s: salt };
    for (const data of [
      encodeFunctionData({
        abi: zenlandFactoryAbi,
        functionName: 'acceptOfferWithPermit',
        args: [offer, '0x', permit],
      }),
      encodeFunctionData({
        abi: zenlandFactoryAbi,
        functionName: 'createOrderWithPermit',
        args: [order, '', permit],
      }),
    ]) {
      const decoded = decodeCall({ to: factory, value: 0n, data }, ctx);
      expect(decoded.kind).toBe('refused');
      expect(partnerRefusal(decoded)).toMatch(/permit/);
    }
  });

  it("the selectors: D21's three calls equal Zenland's list", () => {
    const sel = (name: string) => {
      const f = zenlandFactoryAbi.find((x) => x.name === name);
      if (f === undefined) throw new Error(name);
      return toFunctionSelector(f);
    };
    expect(sel('publishOffer')).toBe('0xb81ff348');
    expect(sel('createOrder')).toBe('0xf93098a1');
    expect(sel('createOrderWithPermit')).toBe('0xc9c68bd3');
  });

  it('the shapes from before D21 (Zenland spec §8) are unknown calls: no listed factory runs them', () => {
    const old = encodeFunctionData({
      abi: parseAbi([
        ...ZENLAND_STRUCTS,
        'function createOrder(OrderParams p) returns (address escrow)',
      ]),
      functionName: 'createOrder',
      args: [order],
    });
    expect(old.slice(0, 10)).toBe('0x5d8f5cfe');
    expect(decodeZenlandFactoryCall(old)).toBeNull();
  });

  it("v1's createEscrow (Zenland D23 removed it from the factory) is an unknown call, never a Zenland deal", () => {
    const v1 = encodeFunctionData({
      abi: parseAbi([
        'struct CreateEscrowParams { bytes32 userSalt; address seller; address agent; address token; uint256 amount; uint256 buyerProtectionTime; bytes32 termsHash; uint256 version; address expectedEscrow; }',
        'function createEscrow(CreateEscrowParams params) returns (address escrow)',
      ]),
      functionName: 'createEscrow',
      args: [
        {
          userSalt: salt,
          seller,
          agent: zero,
          token: usdc,
          amount: 1_000_000n,
          buyerProtectionTime: 604_800n,
          termsHash: keccak256(toHex('terms')),
          version: 1n,
          expectedEscrow: zero,
        },
      ],
    });
    expect(v1.slice(0, 10)).toBe('0x7d7b88b7');
    expect(zenlandFactoryAbi.map((f) => toFunctionSelector(f))).not.toContain('0x7d7b88b7');
    expect(decodeZenlandFactoryCall(v1)).toBeNull();
    expect(decodeCall({ to: factory, value: 0n, data: v1 }, ctx).kind).toBe('unknown');
  });

  it('escrow steps only for an escrow the factory confirmed, with its facts', () => {
    const release = encodeFunctionData({ abi: zenlandEscrowAbi, functionName: 'release' });
    expect(decodeCall({ to: escrow, value: 0n, data: release }, ctx)).toEqual({
      kind: 'zenland-escrow',
      escrow,
      action: { name: 'release' },
      facts: facts.escrows.get(escrow.toLowerCase()),
      token: { address: usdc, symbol: 'USDC', decimals: 6 },
    });
    const split = encodeFunctionData({
      abi: zenlandEscrowAbi,
      functionName: 'proposeSplit',
      args: [6_000n, 4_000n],
    });
    expect(decodeCall({ to: escrow, value: 0n, data: split }, ctx)).toMatchObject({
      action: { name: 'proposeSplit', buyerBps: 6_000n, sellerBps: 4_000n },
    });
    const assign = encodeFunctionData({
      abi: zenlandEscrowAbi,
      functionName: 'assignSeller',
      args: [seller],
    });
    expect(decodeCall({ to: escrow, value: 0n, data: assign }, ctx)).toMatchObject({
      action: { name: 'assignSeller', seller },
    });
    // Same bytes to a contract the factory never confirmed: an unknown call.
    expect(decodeCall({ to: lookalike, value: 0n, data: release }, ctx)).toMatchObject({
      kind: 'unknown',
      to: lookalike,
    });
  });

  it('a look-alike factory (same selector, other address) stays an unknown call', () => {
    expect(decodeCall({ to: lookalike, value: 0n, data: acceptData }, ctx)).toMatchObject({
      kind: 'unknown',
      selector: '0x679f160c',
    });
    const approve = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: [lookalike, 5n],
    });
    expect(decodeCall({ to: usdc, value: 0n, data: approve }, ctx)).not.toHaveProperty(
      'spenderName',
    );
  });

  it('a Zenland call that also sends native coin is not read as Zenland', () => {
    expect(decodeCall({ to: factory, value: 1n, data: acceptData }, ctx).kind).toBe('unknown');
  });

  it('no Zenland on a chain without a factory (mainnets until Zenland launches)', () => {
    expect(
      decodeCall({ to: factory, value: 0n, data: acceptData }, { wallet, chain: chainById(1) })
        .kind,
    ).toBe('unknown');
  });
});

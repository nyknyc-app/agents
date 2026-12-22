import { getAddress, keccak256, toHex } from 'viem';
import type { TypedDataDefinition } from 'viem';
import { describe, expect, it } from 'vitest';
import { chainById } from './chains.ts';
import { decodeTypedMessage } from './decode-message.ts';
import { ZENLAND_OFFER_TYPES, zenlandFactory } from './zenland.ts';

const sepolia = chainById(11_155_111);
const factory =
  zenlandFactory(11_155_111) ?? getAddress('0x0000000000000000000000000000000000000001');
const usdc = getAddress('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238');
// As a dapp sends it over postMessage: JSON, so numbers come as strings.
const message = {
  seller: '0x0000000000000000000000000000000000005e11',
  buyer: '0x0000000000000000000000000000000000000000',
  token: usdc,
  amount: '1200000000',
  agent: '0x0000000000000000000000000000000000000000',
  agentAssignmentFeeBps: '0',
  agentDisputeFeeBps: '0',
  buyerProtectionTime: '604800',
  termsHash: keccak256(toHex('terms')),
  title: 'Logo design',
  salt: keccak256(toHex('salt')),
  validUntil: '2000000000',
  version: '2',
  openMarket: false,
};
const offer = (over: Partial<TypedDataDefinition> = {}): TypedDataDefinition => ({
  domain: { name: 'Zenland', version: '2', chainId: 11_155_111, verifyingContract: factory },
  types: ZENLAND_OFFER_TYPES,
  primaryType: 'Offer',
  message,
  ...over,
});

describe("a Zenland seller's offer (Zenland spec §3.1)", () => {
  it("exactly Zenland's Offer for this chain's factory: shown as an offer, numbers parsed", () => {
    expect(decodeTypedMessage(offer(), sepolia)).toEqual({
      kind: 'zenland-offer',
      factory,
      offer: {
        ...message,
        amount: 1_200_000_000n,
        agentAssignmentFeeBps: 0n,
        agentDisputeFeeBps: 0n,
        buyerProtectionTime: 604_800n,
        validUntil: 2_000_000_000n,
        version: 2n,
      },
      token: { address: usdc, symbol: 'USDC', decimals: 6 },
    });
  });

  it('"Zenland" on another contract: plain typed data with a red line', () => {
    const decoded = decodeTypedMessage(
      offer({
        domain: {
          name: 'Zenland',
          version: '2',
          chainId: 11_155_111,
          verifyingContract: '0x000000000000000000000000000000000000bad0',
        },
      }),
      sepolia,
    );
    expect(decoded).toMatchObject({ kind: 'typed', warnings: ['not-zenland'] });
  });

  it("the factory's domain with other types or another version: not an offer, red line", () => {
    const extra = decodeTypedMessage(
      offer({
        types: { ...ZENLAND_OFFER_TYPES, Extra: [{ name: 'x', type: 'uint256' }] },
      }),
      sepolia,
    );
    expect(extra).toMatchObject({ kind: 'typed', warnings: ['not-zenland'] });
    const v1 = decodeTypedMessage(
      offer({
        domain: { name: 'Zenland', version: '1', chainId: 11_155_111, verifyingContract: factory },
      }),
      sepolia,
    );
    expect(v1).toMatchObject({ kind: 'typed', warnings: ['not-zenland'] });
  });

  it("another chain's offer: other-chain and not-zenland", () => {
    const decoded = decodeTypedMessage(
      offer({ domain: { name: 'Zenland', version: '2', chainId: 1, verifyingContract: factory } }),
      sepolia,
    );
    expect(decoded).toMatchObject({ kind: 'typed', warnings: ['other-chain', 'not-zenland'] });
  });

  it('a mainnet without a Zenland factory: never an offer', () => {
    const decoded = decodeTypedMessage(
      offer({ domain: { name: 'Zenland', version: '2', chainId: 1, verifyingContract: factory } }),
      chainById(1),
    );
    expect(decoded).toMatchObject({ kind: 'typed', warnings: ['not-zenland'] });
  });
});

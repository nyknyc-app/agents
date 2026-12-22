import { readFileSync } from 'node:fs';
import { encodeAbiParameters, hashTypedData, keccak256, toFunctionSelector, toHex } from 'viem';
import type { AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ZENLAND_FACTORIES,
  ZENLAND_OFFER_TYPES,
  ZENLAND_ROLE_OFFER,
  ZENLAND_ROLE_ORDER,
  zenlandEscrowAbi,
  zenlandFactory,
  zenlandFactoryAbi,
} from './zenland.ts';

// Zenland's frozen list (spec §8 of theirs); `just check` keeps this fixture equal to Zenland's own copy.
const fixture = z
  .object({
    escrow: z.array(z.object({ selector: z.string(), signature: z.string() })),
    factory: z.array(z.object({ selector: z.string(), signature: z.string() })),
    constants: z.object({
      ROLE_OFFER: z.string(),
      ROLE_ORDER: z.string(),
      OFFER_TYPEHASH: z.string(),
    }),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL('../../../contracts/test/fixtures/selectors.json', import.meta.url),
        'utf8',
      ),
    ),
  );

const selectorsOf = (abi: readonly { type: string }[]) =>
  new Set(
    abi.filter((f): f is AbiFunction => f.type === 'function').map((f) => toFunctionSelector(f)),
  );

describe('Zenland v2 ABI pieces match the frozen selectors', () => {
  it('every frozen factory function is in the ABI with the same selector', () => {
    const ours = selectorsOf(zenlandFactoryAbi);
    for (const f of fixture.factory)
      expect(ours.has(f.selector as `0x${string}`), f.signature).toBe(true);
  });

  it('every frozen escrow function is in the ABI with the same selector', () => {
    const ours = selectorsOf(zenlandEscrowAbi);
    for (const f of fixture.escrow)
      expect(ours.has(f.selector as `0x${string}`), f.signature).toBe(true);
  });

  it('roles and the offer typehash equal the frozen constants', () => {
    expect(ZENLAND_ROLE_OFFER).toBe(fixture.constants.ROLE_OFFER);
    expect(ZENLAND_ROLE_ORDER).toBe(fixture.constants.ROLE_ORDER);
    const typeString = `Offer(${ZENLAND_OFFER_TYPES.Offer.map((f) => `${f.type} ${f.name}`).join(',')})`;
    expect(keccak256(toHex(typeString))).toBe(fixture.constants.OFFER_TYPEHASH);
  });

  it("the offer's EIP-712 hash is the struct hash Zenland's factory computes (title hashed as a string)", () => {
    const factory = zenlandFactory(11_155_111);
    if (factory === null) throw new Error('no Sepolia factory');
    const offer = {
      seller: '0x0000000000000000000000000000000000000a11',
      buyer: '0x0000000000000000000000000000000000000000',
      token: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      amount: 1_200_000_000n,
      agent: '0x0000000000000000000000000000000000000000',
      agentAssignmentFeeBps: 0n,
      agentDisputeFeeBps: 0n,
      buyerProtectionTime: 604_800n,
      termsHash: keccak256(toHex('terms')),
      title: 'Logo design',
      salt: keccak256(toHex('salt')),
      validUntil: 2_000_000_000n,
      version: 2n,
      openMarket: false,
    } as const;
    const domainSeparator = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'uint256' },
          { type: 'address' },
        ],
        [
          keccak256(
            toHex(
              'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)',
            ),
          ),
          keccak256(toHex('Zenland')),
          keccak256(toHex('2')),
          11_155_111n,
          factory,
        ],
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          ...ZENLAND_OFFER_TYPES.Offer.map((f) =>
            f.type === 'string' ? { type: 'bytes32' } : { type: f.type },
          ),
        ],
        [
          fixture.constants.OFFER_TYPEHASH as `0x${string}`,
          ...ZENLAND_OFFER_TYPES.Offer.map((f) =>
            f.name === 'title' ? keccak256(toHex(offer.title)) : offer[f.name],
          ),
        ],
      ),
    );
    const digest = keccak256(`0x1901${domainSeparator.slice(2)}${structHash.slice(2)}`);
    expect(
      hashTypedData({
        domain: { name: 'Zenland', version: '2', chainId: 11_155_111, verifyingContract: factory },
        types: ZENLAND_OFFER_TYPES,
        primaryType: 'Offer',
        message: offer,
      }),
    ).toBe(digest);
  });

  it("a factory only where Zenland v2 is deployed: the testnet stack's one address on the 3 testnets, no mainnet yet", () => {
    expect([...ZENLAND_FACTORIES.keys()]).toEqual([11_155_111, 421_614, 84_532]);
    for (const chainId of [11_155_111, 421_614, 84_532])
      expect(zenlandFactory(chainId)).toBe('0x582353Da1C83857618D582aa499aB0c8032C87Fb');
    for (const chainId of [1, 42_161, 8453, 137]) expect(zenlandFactory(chainId)).toBeNull();
  });
});

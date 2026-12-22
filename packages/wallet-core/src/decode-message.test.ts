import { describe, expect, it } from 'vitest';
import { chainById } from './chains.ts';
import { PERMIT2, decodePersonalMessage, decodeTypedMessage } from './decode-message.ts';

const base = chainById(8453);

describe('message display (spec §3)', () => {
  it('personal_sign text is shown as text, binary as bytes', () => {
    expect(decodePersonalMessage('Sign in to openbook.example')).toEqual({
      kind: 'text',
      text: 'Sign in to openbook.example',
    });
    expect(decodePersonalMessage({ raw: '0x48656c6c6f0a' })).toEqual({
      kind: 'text',
      text: 'Hello\n',
    });
    expect(decodePersonalMessage({ raw: '0x00ff10' })).toEqual({ kind: 'bytes', hex: '0x00ff10' });
    expect(decodePersonalMessage({ raw: new Uint8Array([0x68, 0x69]) })).toEqual({
      kind: 'text',
      text: 'hi',
    });
  });

  const offer = {
    domain: {
      name: 'Some app',
      version: '2',
      chainId: 8453,
      verifyingContract: '0x00000000000000000000000000000000000000f1',
    },
    types: { Offer: [{ name: 'amount', type: 'uint256' }] },
    primaryType: 'Offer',
    message: { amount: 1n },
  } as const;

  it('ordinary typed data on the right chain has no warning', () => {
    expect(decodeTypedMessage(offer, base)).toMatchObject({
      kind: 'typed',
      primaryType: 'Offer',
      warnings: [],
    });
  });

  it('warns for permits, Permit2, token domains and other chains', () => {
    expect(
      decodeTypedMessage(
        {
          ...offer,
          primaryType: 'Permit',
          types: { Permit: [{ name: 'amount', type: 'uint256' }] },
        },
        base,
      ),
    ).toMatchObject({ warnings: ['token-permission'] });
    expect(
      decodeTypedMessage(
        { ...offer, domain: { ...offer.domain, verifyingContract: PERMIT2 } },
        base,
      ),
    ).toMatchObject({ warnings: ['token-permission'] });
    expect(
      decodeTypedMessage(
        {
          ...offer,
          domain: {
            ...offer.domain,
            verifyingContract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          },
        },
        base,
      ),
    ).toMatchObject({ warnings: ['token-permission'] });
    expect(
      decodeTypedMessage({ ...offer, domain: { ...offer.domain, chainId: 1 } }, base),
    ).toMatchObject({ warnings: ['other-chain'] });
  });

  it('warns for every token permission it can recognise, not only "Permit" (V13 finding 3)', () => {
    const typed = (primaryType: string, fields: readonly string[], extra = {}) =>
      decodeTypedMessage(
        {
          ...offer,
          primaryType,
          types: {
            [primaryType]: fields.map((name) => ({ name, type: 'uint256' })),
            ...extra,
          },
          message: Object.fromEntries(fields.map((f) => [f, 1n])),
        },
        base,
      );
    // EIP-3009 on a token chains.ts doesn't list (EURC, bridged USDC.e, …): moves tokens with one signature.
    expect(typed('TransferWithAuthorization', ['value', 'nonce'])).toMatchObject({
      warnings: ['token-permission'],
    });
    expect(typed('ReceiveWithAuthorization', ['value'])).toMatchObject({
      warnings: ['token-permission'],
    });
    // Marketplace / swap orders (Seaport, CoW, 0x, UniswapX) hand over what they list.
    expect(typed('OrderComponents', ['startTime'])).toMatchObject({
      warnings: ['token-permission'],
    });
    expect(typed('Swap', ['amountIn'])).toMatchObject({ warnings: ['token-permission'] });
    // A permit nested in another struct, and an allowance by field name.
    expect(
      typed('Batch', ['deadline'], { PermitDetails: [{ name: 'amount', type: 'uint256' }] }),
    ).toMatchObject({ warnings: ['token-permission'] });
    expect(typed('Grant', ['spender', 'amount'])).toMatchObject({
      warnings: ['token-permission'],
    });
    // AG9 S6: a LooksRare maker order, a Safe transaction, an EIP-2771 forwarder request, a meta-transaction.
    for (const name of ['Maker', 'SafeTx', 'ForwardRequest', 'MetaTransaction'])
      expect(typed(name, ['nonce'])).toMatchObject({ warnings: ['token-permission'] });
    // Still quiet for ordinary messages.
    expect(typed('Mail', ['contents'])).toMatchObject({ warnings: [] });
  });
});

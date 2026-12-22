// What the approval screen shows for a message (spec §3, T1): plain text for personal_sign, the typed fields for
// EIP-712, and a red warning for anything that gives away tokens (permits, EIP-3009 authorisations, orders, Permit2,
// typed data whose domain is a token: `looksLikeTokenPermission`) or is bound to another chain. A Zenland seller's offer (Zenland spec §3.1) is shown as an offer, but only
// for this chain's factory in zenland.ts with exactly its domain and types; anything else calling itself "Zenland"
// gets a red line.
import { bytesToHex, hexToString, isAddressEqual } from 'viem';
import type { Address, Hex, SignableMessage, TypedDataDefinition } from 'viem';
import { z } from 'zod';
import type { ChainConfig } from './chains.ts';
import { tokenInfo } from './token-info.ts';
import type { TokenInfo } from './token-info.ts';
import {
  ZENLAND_DOMAIN_NAME,
  ZENLAND_DOMAIN_VERSION,
  ZENLAND_OFFER_TYPES,
  zenlandFactory,
} from './zenland.ts';
import type { ZenlandOffer } from './zenland.ts';

/** Uniswap's Permit2, same address on every chain. */
export const PERMIT2: Address = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

/** `not-zenland`: the domain says Zenland, but it isn't Zenland's factory on this chain (or not its exact offer). */
export type MessageWarning = 'token-permission' | 'other-chain' | 'not-zenland';

export type DecodedMessage =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'bytes'; readonly hex: Hex }
  | {
      readonly kind: 'typed';
      readonly domain: TypedDataDefinition['domain'];
      readonly primaryType: string;
      readonly message: Record<string, unknown>;
      readonly warnings: readonly MessageWarning[];
    }
  /** A seller's Zenland offer for this chain's factory: the buyer who pays it gets an escrow with these terms. */
  | {
      readonly kind: 'zenland-offer';
      readonly factory: Address;
      readonly offer: ZenlandOffer;
      readonly token: TokenInfo;
    };

/** Printable UTF-8 text (tabs and newlines allowed), else null. */
function asText(hex: Hex): string | null {
  let text: string;
  try {
    text = hexToString(hex);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex -- the point is to find control characters
  if (text.includes('�') || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text))
    return null;
  return text;
}

export function decodePersonalMessage(message: SignableMessage): DecodedMessage {
  if (typeof message === 'string') return { kind: 'text', text: message };
  const hex = typeof message.raw === 'string' ? message.raw : bytesToHex(message.raw);
  const text = asText(hex);
  return text === null ? { kind: 'bytes', hex } : { kind: 'text', text };
}

const address = z.custom<Address>((v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v));
const bytes32 = z.custom<Hex>((v) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v));
const uint = z.union([z.bigint(), z.number().int(), z.string().regex(/^\d+$/)]).transform(BigInt);
const offerSchema = z
  .object({
    seller: address,
    buyer: address,
    token: address,
    amount: uint,
    agent: address,
    agentAssignmentFeeBps: uint,
    agentDisputeFeeBps: uint,
    buyerProtectionTime: uint,
    termsHash: bytes32,
    title: z.string(),
    salt: bytes32,
    validUntil: uint,
    version: uint,
    openMarket: z.boolean(),
  })
  .strict();

function sameOfferTypes(types: TypedDataDefinition['types']): boolean {
  const names = Object.keys(types).filter((n) => n !== 'EIP712Domain');
  const offer = (types as Record<string, readonly { name: string; type: string }[] | undefined>)[
    'Offer'
  ];
  return (
    names.length === 1 &&
    offer !== undefined &&
    offer.length === ZENLAND_OFFER_TYPES.Offer.length &&
    ZENLAND_OFFER_TYPES.Offer.every((f, i) => offer[i]?.name === f.name && offer[i].type === f.type)
  );
}

/** The offer when this is exactly Zenland's `Offer` for this chain's factory; else null. */
function zenlandOffer(typedData: TypedDataDefinition, chain: ChainConfig): DecodedMessage | null {
  const factory = zenlandFactory(chain.chain.id);
  const { domain } = typedData;
  if (
    factory === null ||
    domain?.verifyingContract === undefined ||
    !isAddressEqual(domain.verifyingContract, factory) ||
    domain.name !== ZENLAND_DOMAIN_NAME ||
    domain.version !== ZENLAND_DOMAIN_VERSION ||
    domain.chainId === undefined ||
    Number(domain.chainId) !== chain.chain.id ||
    domain.salt !== undefined ||
    typedData.primaryType !== 'Offer' ||
    !sameOfferTypes(typedData.types)
  )
    return null;
  const parsed = offerSchema.safeParse(typedData.message);
  if (!parsed.success) return null;
  return {
    kind: 'zenland-offer',
    factory,
    offer: parsed.data,
    token: tokenInfo(chain, parsed.data.token),
  };
}

/**
 * Type names of signatures that hand over tokens: permits (also nested, Permit2's `PermitDetails`), EIP-3009
 * `TransferWithAuthorization` / `ReceiveWithAuthorization` on any token, marketplace and swap orders (Seaport, CoW,
 * 0x, UniswapX), approvals and delegations; and (AG9 S6) LooksRare's `Maker`, Safe's `SafeTx`, EIP-2771 forwarders'
 * `ForwardRequest` and meta-transactions, which run a call or a trade in the wallet's name. A wrong warning costs a
 * second look; a missing one can cost the tokens (V13 finding 3: only "Permit" as the primary type was caught before).
 */
const TOKEN_PERMISSION_TYPE =
  /permit|authori[sz]ation|order|approv|allowance|transfer|withdraw|swap|delegat|maker|safe_?tx|forward|meta_?transaction/i;
/** Field names that name who may take tokens. */
const TOKEN_PERMISSION_FIELD = /^(spender|operator)$/i;

function looksLikeTokenPermission(typedData: TypedDataDefinition): boolean {
  const types = Object.entries(
    typedData.types as Record<string, readonly { name: string; type: string }[] | undefined>,
  ).filter(([name]) => name !== 'EIP712Domain');
  return (
    TOKEN_PERMISSION_TYPE.test(typedData.primaryType) ||
    types.some(
      ([name, fields]) =>
        TOKEN_PERMISSION_TYPE.test(name) ||
        (fields ?? []).some((f) => TOKEN_PERMISSION_FIELD.test(f.name)),
    )
  );
}

export function decodeTypedMessage(
  typedData: TypedDataDefinition,
  chain: ChainConfig,
): DecodedMessage {
  const offer = zenlandOffer(typedData, chain);
  if (offer !== null) return offer;
  const { domain } = typedData;
  const warnings: MessageWarning[] = [];
  const verifying = domain?.verifyingContract;
  const isToken =
    verifying !== undefined &&
    (isAddressEqual(verifying, PERMIT2) ||
      chain.stablecoins.some((t) => isAddressEqual(t.address, verifying)));
  if (isToken || looksLikeTokenPermission(typedData)) warnings.push('token-permission');
  if (domain?.chainId !== undefined && Number(domain.chainId) !== chain.chain.id)
    warnings.push('other-chain');
  const factory = zenlandFactory(chain.chain.id);
  const saysZenland = typeof domain?.name === 'string' && /zenland/i.test(domain.name);
  const isFactory =
    factory !== null && verifying !== undefined && isAddressEqual(verifying, factory);
  if (saysZenland || isFactory) warnings.push('not-zenland');
  return {
    kind: 'typed',
    domain,
    primaryType: typedData.primaryType,
    message: typedData.message,
    warnings,
  };
}

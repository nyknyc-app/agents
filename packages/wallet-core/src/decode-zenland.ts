// Zenland v2 calls on the approval screen (spec §2: "for Zenland calls it shows the escrow address and terms read from
// the chain"; Zenland spec §3–§5). Factory calls are recognised by the factory address in zenland.ts only; escrow
// calls only for escrows the factory's `isEscrow` confirmed on-chain (`ZenlandFacts`, zenland-reader.ts). Anything
// else, a Zenland call that sends native coin, or bytes that don't decode stay "unknown" in decode.ts.
import { decodeFunctionData, isAddressEqual } from 'viem';
import type { Address, Hex } from 'viem';
import type { Call } from './calls.ts';
import type { ChainConfig } from './chains.ts';
import { tokenInfo } from './token-info.ts';
import type { TokenInfo } from './token-info.ts';
import {
  ZENLAND_ROLE_OFFER,
  ZENLAND_ROLE_ORDER,
  predictedKey,
  zenlandEscrowAbi,
  zenlandFactory,
} from './zenland.ts';
import { decodeZenlandFactoryCall } from './zenland-factory-call.ts';
import type { ZenlandEscrowFacts, ZenlandFacts, ZenlandOffer, ZenlandOrder } from './zenland.ts';

export type ZenlandEscrowAction =
  | {
      readonly name:
        | 'accept'
        | 'decline'
        | 'cancelExpired'
        | 'confirmFulfillment'
        | 'openDispute'
        | 'inviteAgent'
        | 'claimAgentTimeout'
        | 'sellerClaim'
        | 'withdrawApplication'
        | 'cancelOrder'
        | 'release'
        | 'sellerRefund';
    }
  | {
      readonly name: 'proposeSplit' | 'approveSplit' | 'agentResolve';
      /** Basis points of the escrow's amount (10,000 = all). */
      readonly buyerBps: bigint;
      readonly sellerBps: bigint;
    }
  | { readonly name: 'assignSeller'; readonly seller: Address }
  | { readonly name: 'applyToOrder'; readonly note: string };

export type ZenlandDecodedCall =
  /** Pay for a seller's offer: the escrow is created ACTIVE and funded from this wallet (approve first, A4). */
  | {
      readonly kind: 'zenland-accept-offer';
      readonly factory: Address;
      readonly offer: ZenlandOffer;
      readonly token: TokenInfo;
      /** Read on-chain (`predictEscrow`); null when it couldn't be read. */
      readonly escrow: Address | null;
    }
  /** A buyer's order, funded from this wallet; seller 0 = sellers apply. */
  | {
      readonly kind: 'zenland-create-order';
      readonly factory: Address;
      readonly order: ZenlandOrder;
      /** The listing text the factory emits for an open-market order (D21; public for good). '' = none. */
      readonly termsText: string;
      readonly token: TokenInfo;
      readonly escrow: Address | null;
    }
  /** List an offer on the open market (moves no money). */
  | {
      readonly kind: 'zenland-publish-offer';
      readonly factory: Address;
      readonly offer: ZenlandOffer;
      /** The listing text the factory emits with the offer (D21; public for good). '' = none. */
      readonly termsText: string;
      readonly token: TokenInfo;
    }
  /** Approve or withdraw one of this wallet's offers by its hash (moves no money). */
  | {
      readonly kind: 'zenland-offer-status';
      readonly factory: Address;
      readonly action: 'approve' | 'revoke';
      readonly offerHash: Hex;
    }
  /** A step in an existing deal, with the deal's facts read on-chain. */
  | {
      readonly kind: 'zenland-escrow';
      readonly escrow: Address;
      readonly action: ZenlandEscrowAction;
      readonly facts: ZenlandEscrowFacts;
      readonly token: TokenInfo;
    };

type Refused = { readonly kind: 'refused'; readonly to: Address; readonly reason: string };

export type ZenlandContext = {
  readonly wallet: Address;
  readonly chain: ChainConfig;
  readonly zenland?: ZenlandFacts | undefined;
};

function predicted(
  facts: ZenlandFacts | undefined,
  role: Hex,
  salt: Hex,
  creator: Address,
  version: bigint,
): Address | null {
  return facts?.predicted.get(predictedKey(role, salt, creator, version)) ?? null;
}

function decodeFactoryCall(
  call: Call,
  factory: Address,
  ctx: ZenlandContext,
): ZenlandDecodedCall | Refused | null {
  const decoded = decodeZenlandFactoryCall(call.data);
  if (decoded === null) return null;
  switch (decoded.name) {
    case 'acceptOffer': {
      const offer = decoded.offer;
      return {
        kind: 'zenland-accept-offer',
        factory,
        offer,
        token: tokenInfo(ctx.chain, offer.token),
        escrow: predicted(ctx.zenland, ZENLAND_ROLE_OFFER, offer.salt, offer.seller, offer.version),
      };
    }
    case 'createOrder': {
      const order = decoded.order;
      return {
        kind: 'zenland-create-order',
        factory,
        order,
        termsText: decoded.termsText,
        token: tokenInfo(ctx.chain, order.token),
        escrow: predicted(ctx.zenland, ZENLAND_ROLE_ORDER, order.salt, ctx.wallet, order.version),
      };
    }
    case 'publishOffer': {
      const offer = decoded.offer;
      return {
        kind: 'zenland-publish-offer',
        factory,
        offer,
        termsText: decoded.termsText,
        token: tokenInfo(ctx.chain, offer.token),
      };
    }
    case 'approveOffer':
    case 'revokeOffer':
      return {
        kind: 'zenland-offer-status',
        factory,
        action: decoded.name === 'approveOffer' ? 'approve' : 'revoke',
        offerHash: decoded.offerHash,
      };
    case 'permit':
      return {
        kind: 'refused',
        to: call.to,
        reason: 'NYKNYC pays Zenland with an exact approval, never with a permit',
      };
  }
}

function escrowAction(data: Hex): ZenlandEscrowAction | null {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: zenlandEscrowAbi, data });
  } catch {
    return null;
  }
  switch (decoded.functionName) {
    case 'accept':
    case 'decline':
    case 'cancelExpired':
    case 'confirmFulfillment':
    case 'openDispute':
    case 'inviteAgent':
    case 'claimAgentTimeout':
    case 'sellerClaim':
    case 'withdrawApplication':
    case 'cancelOrder':
    case 'release':
    case 'sellerRefund':
      return { name: decoded.functionName };
    case 'proposeSplit':
    case 'approveSplit':
    case 'agentResolve':
      return {
        name: decoded.functionName,
        buyerBps: decoded.args[0],
        sellerBps: decoded.args[1],
      };
    case 'assignSeller':
      return { name: 'assignSeller', seller: decoded.args[0] };
    case 'applyToOrder':
      return { name: 'applyToOrder', note: decoded.args[0] };
    case 'token':
    case 'amount':
    case 'buyer':
    case 'seller':
    case 'agent':
    case 'state':
      return null;
  }
}

/** The Zenland reading of a call, or null when it isn't one (decode.ts then decodes it as usual). */
export function decodeZenlandCall(
  call: Call,
  ctx: ZenlandContext,
): ZenlandDecodedCall | Refused | null {
  if (call.value !== 0n) return null;
  const factory = zenlandFactory(ctx.chain.chain.id);
  if (factory === null) return null;
  if (isAddressEqual(call.to, factory)) return decodeFactoryCall(call, factory, ctx);
  const facts = ctx.zenland?.escrows.get(call.to.toLowerCase());
  if (facts === undefined) return null;
  const action = escrowAction(call.data);
  if (action === null) return null;
  return {
    kind: 'zenland-escrow',
    escrow: call.to,
    action,
    facts,
    token: tokenInfo(ctx.chain, facts.token),
  };
}

/** True when `spender` is this chain's Zenland factory (the screen names it in a Pay batch's approvals). */
export function isZenlandFactory(chainId: number, spender: Address): boolean {
  const factory = zenlandFactory(chainId);
  return factory !== null && isAddressEqual(factory, spender);
}

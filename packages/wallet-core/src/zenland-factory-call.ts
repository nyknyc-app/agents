// One reading of a call's bytes to the Zenland factory, for decode-zenland.ts and zenland-reader.ts: the D21 shapes
// (`publishOffer` / `createOrder` with a listing `termsText`), the only ones any factory in `ZENLAND_FACTORIES` runs.
// No v1 path: Zenland D23 removed `createEscrow` from the factory.
// A call that doesn't match (or a view) is null: the screen shows it as an unknown call.
import { decodeFunctionData } from 'viem';
import type { Hex } from 'viem';
import { zenlandFactoryAbi } from './zenland.ts';
import type { ZenlandOffer, ZenlandOrder } from './zenland.ts';

export type ZenlandFactoryCall =
  | { readonly name: 'acceptOffer'; readonly offer: ZenlandOffer }
  | { readonly name: 'createOrder'; readonly order: ZenlandOrder; readonly termsText: string }
  | { readonly name: 'publishOffer'; readonly offer: ZenlandOffer; readonly termsText: string }
  | { readonly name: 'approveOffer' | 'revokeOffer'; readonly offerHash: Hex }
  /** `acceptOfferWithPermit` / `createOrderWithPermit`: NYKNYC never pays with a permit (A4). */
  | { readonly name: 'permit' };

export function decodeZenlandFactoryCall(data: Hex): ZenlandFactoryCall | null {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: zenlandFactoryAbi, data });
  } catch {
    return null;
  }
  switch (decoded.functionName) {
    case 'acceptOffer':
      return { name: 'acceptOffer', offer: decoded.args[0] };
    case 'createOrder':
      return { name: 'createOrder', order: decoded.args[0], termsText: decoded.args[1] };
    case 'publishOffer':
      return { name: 'publishOffer', offer: decoded.args[0], termsText: decoded.args[2] };
    case 'approveOffer':
    case 'revokeOffer':
      return { name: decoded.functionName, offerHash: decoded.args[0] };
    case 'acceptOfferWithPermit':
    case 'createOrderWithPermit':
      return { name: 'permit' };
    case 'isEscrow':
    case 'predictEscrow':
      return null;
  }
}

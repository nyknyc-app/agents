// Zenland v2 (spec §2, §3, §7; Zenland's v2 spec §3–§5): the factory per chain, the ABI
// pieces NYKNYC decodes, and the EIP-712 `Offer` a seller signs. Only what the approval screen and the tests need.
//
// Invariant: Zenland calls and offers are recognised by the factory ADDRESS in `ZENLAND_FACTORIES`, never by a
// selector or a domain name alone; a look-alike contract stays an "unknown call" (and a look-alike offer gets a red
// line, decode-message.ts). Escrows are recognised only after the factory's `isEscrow` said so on-chain
// (zenland-reader.ts). Selectors must equal the frozen list `contracts/test/fixtures/selectors.json` (zenland.test.ts).
import { getAddress, parseAbi } from 'viem';
import type { Address, Hex } from 'viem';

/**
 * The Zenland v2 factory proxy per chain. The testnets: one address on all three (Zenland's third testnet stack, behind
 * new.zen.land); EIP-712 domain "Zenland" / "2" / chain id / this address. Checked on-chain 2026-12-21: v2 on all
 * three, every factory and escrow selector of selectors.json in the implementations' code (PLAN.md VT1). The mainnets
 * get theirs at Zenland's launch, after the same check (`eip712Domain()`, the implementation's selectors); until then
 * Zenland calls there are shown as unknown calls.
 */
const TESTNET_LAUNCH_FACTORY = getAddress('0x582353Da1C83857618D582aa499aB0c8032C87Fb');
export const ZENLAND_FACTORIES: ReadonlyMap<number, Address> = new Map([
  [11_155_111, TESTNET_LAUNCH_FACTORY],
  [421_614, TESTNET_LAUNCH_FACTORY],
  [84_532, TESTNET_LAUNCH_FACTORY],
]);

export function zenlandFactory(chainId: number): Address | null {
  return ZENLAND_FACTORIES.get(chainId) ?? null;
}

/** EIP-712 domain name and version of the v2 factory (Zenland spec §3.1). */
export const ZENLAND_DOMAIN_NAME = 'Zenland';
export const ZENLAND_DOMAIN_VERSION = '2';

/** `keccak256("OFFER")` / `keccak256("ORDER")` as the factory's ROLE_OFFER / ROLE_ORDER (selectors.json constants). */
export const ZENLAND_ROLE_OFFER: Hex =
  '0xf032fae8228384a8c56cf059b50c01b091dc4ab5bae320af6d97e70d1fc263b6';
export const ZENLAND_ROLE_ORDER: Hex =
  '0x0ed387bc35f438730563bc595aa5216e610427d2031f66e5100208e70f74537e';

export const ZENLAND_STRUCTS = [
  'struct Offer { address seller; address buyer; address token; uint256 amount; address agent; uint256 agentAssignmentFeeBps; uint256 agentDisputeFeeBps; uint256 buyerProtectionTime; bytes32 termsHash; string title; bytes32 salt; uint256 validUntil; uint256 version; bool openMarket; }',
  'struct OrderParams { bytes32 salt; address seller; address token; uint256 amount; address agent; uint256 agentAssignmentFeeBps; uint256 agentDisputeFeeBps; uint256 buyerProtectionTime; bytes32 termsHash; string title; uint256 version; address expectedEscrow; bool openMarket; }',
  'struct PermitParams { uint256 deadline; uint8 v; bytes32 r; bytes32 s; }',
] as const;

/**
 * The factory functions a NYKNYC wallet may call (selectors.json "factory"), plus the views the reader uses. Zenland
 * D23 (2026-12-19, fresh-only factory) removed the v1 path (`createEscrow`, `predictAddress`): such a call is unknown.
 */
export const zenlandFactoryAbi = parseAbi([
  ...ZENLAND_STRUCTS,
  'function approveOffer(bytes32 offerHash)',
  'function revokeOffer(bytes32 offerHash)',
  'function publishOffer(Offer o, bytes signature, string termsText)',
  'function acceptOffer(Offer o, bytes signature) returns (address escrow)',
  'function createOrder(OrderParams p, string termsText) returns (address escrow)',
  'function acceptOfferWithPermit(Offer o, bytes signature, PermitParams permit) returns (address escrow)',
  'function createOrderWithPermit(OrderParams p, string termsText, PermitParams permit) returns (address escrow)',
  'function isEscrow(address escrow) view returns (bool)',
  'function predictEscrow(bytes32 role, bytes32 userSalt, address creator, uint256 version) view returns (address)',
]);

/** Escrow functions (selectors.json "escrow", v1 and v2) and the views the reader uses. */
export const zenlandEscrowAbi = parseAbi([
  'function accept()',
  'function decline()',
  'function cancelExpired()',
  'function confirmFulfillment()',
  'function openDispute()',
  'function inviteAgent()',
  'function claimAgentTimeout()',
  'function sellerClaim()',
  'function applyToOrder(string note)',
  'function withdrawApplication()',
  'function cancelOrder()',
  'function release()',
  'function sellerRefund()',
  'function proposeSplit(uint256 buyerBps, uint256 sellerBps)',
  'function approveSplit(uint256 expectedBuyerBps, uint256 expectedSellerBps)',
  'function agentResolve(uint256 buyerBps, uint256 sellerBps)',
  'function assignSeller(address chosen)',
  'function token() view returns (address)',
  'function amount() view returns (uint256)',
  'function buyer() view returns (address)',
  'function seller() view returns (address)',
  'function agent() view returns (address)',
  'function state() view returns (uint8)',
]);

/** The EIP-712 types of a seller's offer (Zenland spec §3.1, typehash `OFFER_TYPEHASH` in selectors.json). */
export const ZENLAND_OFFER_TYPES = {
  Offer: [
    { name: 'seller', type: 'address' },
    { name: 'buyer', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'agent', type: 'address' },
    { name: 'agentAssignmentFeeBps', type: 'uint256' },
    { name: 'agentDisputeFeeBps', type: 'uint256' },
    { name: 'buyerProtectionTime', type: 'uint256' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'title', type: 'string' },
    { name: 'salt', type: 'bytes32' },
    { name: 'validUntil', type: 'uint256' },
    { name: 'version', type: 'uint256' },
    { name: 'openMarket', type: 'bool' },
  ],
} as const;

export type ZenlandOffer = {
  readonly seller: Address;
  /** Zero address = anyone with the link (or the open market). */
  readonly buyer: Address;
  readonly token: Address;
  /** What the seller receives on release. */
  readonly amount: bigint;
  /** Zero address = no agent. */
  readonly agent: Address;
  readonly agentAssignmentFeeBps: bigint;
  readonly agentDisputeFeeBps: bigint;
  readonly buyerProtectionTime: bigint;
  readonly termsHash: Hex;
  readonly title: string;
  readonly salt: Hex;
  readonly validUntil: bigint;
  readonly version: bigint;
  readonly openMarket: boolean;
};

export type ZenlandOrder = {
  readonly salt: Hex;
  /** Zero address = an open order: sellers apply, the buyer picks one. */
  readonly seller: Address;
  readonly token: Address;
  readonly amount: bigint;
  readonly agent: Address;
  readonly agentAssignmentFeeBps: bigint;
  readonly agentDisputeFeeBps: bigint;
  readonly buyerProtectionTime: bigint;
  readonly termsHash: Hex;
  readonly title: string;
  readonly version: bigint;
  readonly expectedEscrow: Address;
  readonly openMarket: boolean;
};

/** Escrow states, v1 0–8 and v2's OPEN (EscrowTypesV2.EscrowState). */
export const ZENLAND_ESCROW_STATES = [
  'pending',
  'active',
  'fulfilled',
  'released',
  'disputed',
  'agent-invited',
  'agent-resolved',
  'refunded',
  'split',
  'open',
] as const;
export type ZenlandEscrowState = (typeof ZENLAND_ESCROW_STATES)[number];

/** What the reader found on-chain about an escrow the calls touch (only escrows the factory's `isEscrow` names). */
export type ZenlandEscrowFacts = {
  readonly token: Address;
  readonly amount: bigint;
  readonly buyer: Address;
  /** Zero address on an open order. */
  readonly seller: Address;
  readonly agent: Address;
  /** null when the state number is not one Zenland defines. */
  readonly state: ZenlandEscrowState | null;
};

/**
 * Chain reads the screen shows next to Zenland calls (zenland-reader.ts), keyed by lower-case address. `predicted`:
 * the escrow address an `acceptOffer` / `createOrder` call will create, key `predictedKey(role, salt, creator)`.
 */
export type ZenlandFacts = {
  readonly escrows: ReadonlyMap<string, ZenlandEscrowFacts>;
  readonly predicted: ReadonlyMap<string, Address>;
};

export const NO_ZENLAND_FACTS: ZenlandFacts = { escrows: new Map(), predicted: new Map() };

export function predictedKey(role: Hex, salt: Hex, creator: Address, version: bigint): string {
  return `${role}:${salt.toLowerCase()}:${creator.toLowerCase()}:${version.toString()}`;
}

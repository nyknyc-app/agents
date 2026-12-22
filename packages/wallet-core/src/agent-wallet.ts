// Agent wallets (spec §14.3, AO1 = A): a small wallet of its own for one AI agent, like a prepaid card. Signers =
// [the agent's key, the owner main wallet's keys], 1-of-N, so the owner can always take the money back or remove the
// agent's key with one Face ID. Salt = `agentWalletSalt(agentId)`. The API puts the owner's keys into the init data;
// the SDK takes them only after reading the owner's list itself (§14.3 "Who checks the owner's half").
//
// Known limit of AO1 (owner's choice): the agent key is a full root signer. A stolen key can remove the owner. What
// stops a *tricked* agent that still goes through NYKNYC's code is `agentCallRefusal`: the SDK never signs and the
// API never quotes a call that changes the wallet's keys, modules, nonce or recovery.
import { isAddressEqual } from 'viem';
import type { Address, Hex } from 'viem';
import { FACTORY_STAKER } from './addresses.ts';
import { decodeExecute } from './calls.ts';
import type { Call } from './calls.ts';
import { decodeCall, partnerRefusal } from './decode.ts';
import type { DecodeContext } from './decode.ts';
import { ecdsaGuardian, sameGuardian } from './guardians.ts';
import type { Guardian } from './guardians.ts';
import { agentWalletSalt } from './salt.ts';
import { factoryData, walletAddress } from './wallet.ts';
import type { WalletDeployment } from './wallet.ts';

/**
 * The agent's wallet: the agent key at index 0, then `ownerGuardians` in their order (the owner main wallet's list:
 * on-chain where it is deployed, its original list where it is deployed nowhere). A3/E2 hold through
 * `encodeValidatorData` (no duplicate, no zero address, ≤ 10 keys).
 */
export function createAgentWallet(args: {
  readonly agentId: bigint;
  readonly agentSigner: Address;
  readonly ownerGuardians: readonly Guardian[];
}): WalletDeployment {
  if (args.ownerGuardians.length === 0)
    throw new Error("an agent wallet needs the owner's keys next to the agent's");
  const salt = agentWalletSalt(args.agentId);
  const initialGuardians = [ecdsaGuardian(args.agentSigner), ...args.ownerGuardians];
  return {
    address: walletAddress(initialGuardians, salt),
    salt,
    initialGuardians,
    factory: FACTORY_STAKER,
    factoryData: factoryData(initialGuardians, salt),
  };
}

const KEYS_REASON =
  "an agent never changes its wallet's keys, modules or recovery (spec §14.3); the owner does that in the app";

/**
 * Why an agent may not send these calls, or null if it may. Refused: an empty list, everything `decodeCall` refuses
 * (any call to the wallet itself, the EntryPoint, RecoveryAction…), and every kind a partner may not ask for (key
 * changes, backup words).
 */
export function agentCallRefusal(calls: readonly Call[], ctx: DecodeContext): string | null {
  if (calls.length === 0) return 'no calls';
  for (const call of calls) {
    const decoded = decodeCall(call, ctx);
    if (decoded.kind === 'refused') return decoded.reason;
    if (partnerRefusal(decoded) !== null) return KEYS_REASON;
  }
  return null;
}

/**
 * The same for a userOp's callData (the API's quote): only Kernel `execute` in single or batch call mode, canonical
 * bytes (`decodeExecute`; never delegatecall or try mode), then `agentCallRefusal`.
 */
export function agentCallDataRefusal(callData: Hex, ctx: DecodeContext): string | null {
  let calls: Call[];
  try {
    calls = decodeExecute(callData);
  } catch {
    return 'not a plain Kernel execute call';
  }
  return agentCallRefusal(calls, ctx);
}

/**
 * What the owner does on an agent wallet from the app (spec §14.3, AG7 parts 2–3): take the money back, remove the
 * agent's key, or add keys the owner's main wallet got after the agent was made ("Add your new device").
 */
export type OwnerAgentAction = 'take-back' | 'remove-key' | 'add-key';

/** What the owner check knows about the agent wallet (the API from its records, the app from its own reads). */
export type OwnerAgentFacts = {
  readonly agentSigner: Address;
  /** The owner's main wallet: the only place money goes. */
  readonly ownerWallet: Address;
  /** The agent wallet's original list ([agent key, the owner's keys at registration]). */
  readonly original: readonly Guardian[];
  /** Keys that are the owner's (the API: the account's recorded approvers; the app: those the main wallet lists too). */
  readonly ownerKeys: readonly Guardian[];
};

export type OwnerAgentCheck =
  | { readonly ok: true; readonly action: OwnerAgentAction }
  | { readonly ok: false; readonly reason: string };

/** At most this many transfers in one "Take the money back" op (the coin + tokens of one network). */
export const OWNER_TAKE_BACK_MAX_CALLS = 20;

/**
 * Why a `renew` to `next` that keeps the agent's key is not "add the owner's newer keys", or null: `next` = the agent
 * wallet's original list, in order, then at least one more key, each one of the owner's (never a stranger's, never
 * the agent's twice: the decoder's A3/E2 refuse duplicates and more than 10 keys).
 */
function addKeyRefusal(next: readonly Guardian[], facts: OwnerAgentFacts): string | null {
  const kept = facts.original.every((g, i) => {
    const n = next[i];
    return n !== undefined && sameGuardian(n, g);
  });
  if (!kept) return "the new list doesn't keep the agent wallet's keys in their order";
  const added = next.slice(facts.original.length);
  if (added.length === 0) return 'the new list adds no key';
  if (!added.every((g) => facts.ownerKeys.some((o) => sameGuardian(o, g))))
    return 'a key in the new list is not one of yours';
  return null;
}

/**
 * The only ops the owner signs on an agent wallet, checked by the app before Face ID and by the API before it quotes:
 * **take back** = transfers of the native coin and ERC-20 tokens to the owner's main wallet only (each asset once,
 * every amount > 0); **remove the key** = exactly one `renew` (A3 checked by the decoder) to a list without the agent's
 * key, every key left from the original list or the owner's (AG9 A3); **add keys** = exactly one `renew` to the
 * original list + owner keys appended (`addKeyRefusal`; the agent key stays). Nothing else, never two in one op.
 */
export function ownerAgentCallsCheck(
  calls: readonly Call[],
  ctx: DecodeContext,
  facts: OwnerAgentFacts,
): OwnerAgentCheck {
  if (calls.length === 0) return { ok: false, reason: 'no calls' };
  const decoded = calls.map((call) => decodeCall(call, ctx));
  const first = decoded[0];
  if (first?.kind === 'change-approvers') {
    if (decoded.length !== 1) return { ok: false, reason: 'a key change is an op of its own' };
    if (!first.approvers.some((g) => sameGuardian(g, ecdsaGuardian(facts.agentSigner)))) {
      // AG9 A3: what stays is the wallet's own keys or the owner's, never a key slipped in with the removal.
      const known = [...facts.original, ...facts.ownerKeys];
      if (!first.approvers.every((g) => known.some((k) => sameGuardian(k, g))))
        return { ok: false, reason: 'a key in the new list is not one of yours' };
      return { ok: true, action: 'remove-key' };
    }
    const refusal = addKeyRefusal(first.approvers, facts);
    return refusal === null ? { ok: true, action: 'add-key' } : { ok: false, reason: refusal };
  }
  if (decoded.length > OWNER_TAKE_BACK_MAX_CALLS) return { ok: false, reason: 'too many calls' };
  const assets: Address[] = [];
  let coin = false;
  for (const d of decoded) {
    if (d.kind === 'native-transfer') {
      if (coin || d.value === 0n || !isAddressEqual(d.to, facts.ownerWallet))
        return { ok: false, reason: 'the coin goes only once, and only to your main wallet' };
      coin = true;
    } else if (d.kind === 'token-transfer') {
      if (
        d.amount === 0n ||
        !isAddressEqual(d.to, facts.ownerWallet) ||
        assets.some((a) => isAddressEqual(a, d.token.address))
      )
        return { ok: false, reason: 'each token goes only once, and only to your main wallet' };
      assets.push(d.token.address);
    } else {
      return { ok: false, reason: `not a transfer to your main wallet (${d.kind})` };
    }
  }
  return { ok: true, action: 'take-back' };
}

/** The same for a userOp's callData (the API's quote): a plain Kernel `execute` only. */
export function ownerAgentCallDataCheck(
  callData: Hex,
  ctx: DecodeContext,
  facts: OwnerAgentFacts,
): OwnerAgentCheck {
  let calls: Call[];
  try {
    calls = decodeExecute(callData);
  } catch {
    return { ok: false, reason: 'not a plain Kernel execute call' };
  }
  return ownerAgentCallsCheck(calls, ctx, facts);
}

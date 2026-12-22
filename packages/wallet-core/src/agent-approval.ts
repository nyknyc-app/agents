// The owner turns an agent on (spec §14.3 "Turning an agent on", AG9 A1/A2): their main wallet signs EIP-712
// `NyknycAgent(string purpose, string agent, address signer, uint256 dailyLimitMicros)` in the domain
// { name: "NYKNYC", version: "1", chainId } as an ordinary ERC-1271 message (Kernel's wrapped hash, E1 case 2), with
// one Face ID (or the words password). The API checks it on that chain with `isValidSignature` (ERC-6492 where the
// main wallet isn't deployed) before it pays anything for the agent: a sign-in session alone can make an agent, but
// only the owner's key can let it spend, and only for the key the agent registered and up to that daily limit.
//
// Invariants:
// - The message names the agent id, the agent key's address and the daily limit; any change to the key or a higher
//   limit needs a new signature. `purpose` is fixed.
// - Partners can never get a message in NYKNYC's own domain signed (`isNyknycDomain`, refused by the popup), so a dapp
//   can't make the owner approve an agent by asking for "a signature".
import type { Address, TypedDataDefinition } from 'viem';
import { accountIdSchema } from './salt.ts';
import type { PartnerMessage } from './messages.ts';

export const AGENT_APPROVAL_PURPOSE = 'turn on agent';

export const AGENT_APPROVAL_TYPES = {
  NyknycAgent: [
    { name: 'purpose', type: 'string' },
    { name: 'agent', type: 'string' },
    { name: 'signer', type: 'address' },
    { name: 'dailyLimitMicros', type: 'uint256' },
  ],
} as const;

export type AgentApproval = {
  /** The agent's id (UUID). */
  readonly agentId: string;
  /** The key the agent registered (its wallet's first signer). */
  readonly signer: Address;
  /** The daily fee limit the owner allows, in micro-USD. */
  readonly dailyLimitMicros: bigint;
  /** The chain whose wallet signs (Kernel's wrapped hash binds it too). */
  readonly chainId: number;
};

/** The message the owner's main wallet signs. Throws on an agent id that isn't a UUID or a limit ≤ 0. */
export function agentApprovalMessage(approval: AgentApproval): PartnerMessage {
  if (approval.dailyLimitMicros <= 0n) throw new Error('the daily limit must be above 0');
  const typedData: TypedDataDefinition<typeof AGENT_APPROVAL_TYPES, 'NyknycAgent'> = {
    domain: { name: 'NYKNYC', version: '1', chainId: approval.chainId },
    types: AGENT_APPROVAL_TYPES,
    primaryType: 'NyknycAgent',
    message: {
      purpose: AGENT_APPROVAL_PURPOSE,
      agent: accountIdSchema.parse(approval.agentId),
      signer: approval.signer,
      dailyLimitMicros: approval.dailyLimitMicros,
    },
  };
  return { kind: 'typed_data', typedData };
}

/**
 * True for typed data in NYKNYC's own name (domain name "NYKNYC" in any case or spacing, or a `Nyknyc…` type): only
 * NYKNYC's app signs those. The popup refuses them from partners.
 */
export function isNyknycDomain(typedData: TypedDataDefinition): boolean {
  const name = typedData.domain?.name;
  if (typeof name === 'string' && /nyknyc/i.test(name.replace(/[^a-z]/gi, ''))) return true;
  return Object.keys(typedData.types).some((type) => /^nyknyc/i.test(type));
}

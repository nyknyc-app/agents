// Wallet salt (spec §1.1): keccak256(abi.encode("nyknyc.v2", uint256 accountId, uint256 walletIndex)).
// The API's account id is a UUID (decided in V5 for V6: ids in URLs don't reveal how many accounts exist); in the salt
// it is the UUID's 128-bit value as a uint256. The address also depends on the first passkey (init data), so a
// guessable salt gives nobody power over the wallet.
import { encodeAbiParameters, keccak256 } from 'viem';
import type { Hex } from 'viem';
import { z } from 'zod';
import { AGENT_SALT_DOMAIN, WALLET_SALT_DOMAIN } from './invariants.ts';

export const accountIdSchema = z.uuid();
export const walletIndexSchema = z.int().min(0).max(255);

/** UUID → uint256 for the salt (account ids and agent ids alike). Throws on anything that isn't a UUID. */
export function accountIdToUint(accountId: string): bigint {
  return BigInt(`0x${accountIdSchema.parse(accountId).replaceAll('-', '')}`);
}

export function walletSalt(accountId: bigint, walletIndex: number): Hex {
  const index = walletIndexSchema.parse(walletIndex);
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'uint256' }, { type: 'uint256' }],
      [WALLET_SALT_DOMAIN, accountId, BigInt(index)],
    ),
  );
}

/**
 * An agent wallet's salt (spec §14.3): `keccak256(abi.encode("nyknyc.v2.agent", uint256 agentId))`, the agent's UUID
 * as its 128-bit value (`accountIdToUint`). One wallet per agent: a new agent key means a new agent.
 */
export function agentWalletSalt(agentId: bigint): Hex {
  if (agentId < 0n || agentId >= 1n << 128n) throw new Error('an agent id is a 128-bit UUID value');
  return keccak256(
    encodeAbiParameters([{ type: 'string' }, { type: 'uint256' }], [AGENT_SALT_DOMAIN, agentId]),
  );
}

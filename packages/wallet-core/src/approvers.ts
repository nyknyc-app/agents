// Managing approvers (spec §1.3): add / remove a passkey with `renew` on WeightedValidator. The current list is always
// re-read from the chain, never taken from the client or the API. Every new list passes A3 (validator-data.ts).
import { encodeFunctionData } from 'viem';
import type { Address, PublicClient } from 'viem';
import { weightedValidatorAbi } from './abis.ts';
import { WEIGHTED_VALIDATOR } from './addresses.ts';
import type { Call } from './calls.ts';
import { guardianFromKey, sameGuardian } from './guardians.ts';
import type { Guardian } from './guardians.ts';
import { assertSafeGuardianSet, encodeValidatorData } from './validator-data.ts';
import { isDeployed } from './user-op.ts';
import type { WalletOnChain } from './user-op.ts';

/**
 * The wallet's guardians on this chain, in on-chain order (= signature index). If the wallet isn't deployed here,
 * the first userOp deploys it with its ORIGINAL guardians (A1), so those are the list.
 * Throws if the chain holds a set that breaks A3; the app must then stop and show a warning, not sign anything.
 * `blockNumber`: every read at that block (`readWalletOnChain` always gives one).
 */
export async function readGuardians(
  client: PublicClient,
  wallet: WalletOnChain,
  blockNumber?: bigint,
): Promise<Guardian[]> {
  if (!wallet.deployed) return [...wallet.deployment.initialGuardians];
  return readDeployedGuardians(client, wallet.deployment.address, blockNumber);
}

/** The guardian list of a wallet that is deployed on this chain, in on-chain order; throws on a set breaking A3. */
export async function readDeployedGuardians(
  client: PublicClient,
  account: Address,
  blockNumber?: bigint,
): Promise<Guardian[]> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [, threshold, length] = await client.readContract({
    address: WEIGHTED_VALIDATOR,
    abi: weightedValidatorAbi,
    functionName: 'weightedStorage',
    args: [account],
    ...at,
  });
  const entries = await Promise.all(
    Array.from({ length }, async (_, i) => {
      const [type, weight, key] = await client.readContract({
        address: WEIGHTED_VALIDATOR,
        abi: weightedValidatorAbi,
        functionName: 'guardian',
        args: [BigInt(i), account],
        ...at,
      });
      return { guardian: guardianFromKey(type, key), weight };
    }),
  );
  assertSafeGuardianSet({ threshold, delay: 0, entries });
  return entries.map((e) => e.guardian);
}

/**
 * Reads `deployed` and the guardian list together, all at one block (returned): a public RPC answers each request
 * from a backend of its choice, some a block or two behind, so unpinned reads could mix the list's length from one
 * block with its entries from another (V13 finding 1). Read the nonce of an op built on this list at the same block
 * (`readNonce(…, blockNumber)`): a list some later op changed then comes with a used nonce, and the op fails.
 */
export async function readWalletOnChain(
  client: PublicClient,
  deployment: WalletOnChain['deployment'],
): Promise<{ wallet: WalletOnChain; guardians: Guardian[]; blockNumber: bigint }> {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const wallet = {
    deployment,
    deployed: await isDeployed(client, deployment.address, blockNumber),
  };
  return { wallet, guardians: await readGuardians(client, wallet, blockNumber), blockNumber };
}

/** `renew` call that sets exactly `next` (threshold 100, each weight 100). The wallet calls the validator itself. */
export function renewCall(next: readonly Guardian[]): Call {
  return {
    to: WEIGHTED_VALIDATOR,
    value: 0n,
    data: encodeFunctionData({
      abi: weightedValidatorAbi,
      functionName: 'renew',
      args: [encodeValidatorData(next)],
    }),
  };
}

/** Adds a key after the current ones, so every existing key keeps its signature index. */
export function addApproverCall(current: readonly Guardian[], added: Guardian): Call {
  if (current.some((g) => sameGuardian(g, added)))
    throw new Error('this key is already an approver');
  return renewCall([...current, added]);
}

/** Removes one key. Refused if it would leave no approver (A3: an empty list accepts any signature). */
export function removeApproverCall(current: readonly Guardian[], removed: Guardian): Call {
  const next = current.filter((g) => !sameGuardian(g, removed));
  if (next.length === current.length) throw new Error('this key is not an approver');
  return renewCall(next);
}

// Reading a userOp's result from a transaction receipt (spec §9.4). Only the EntryPoint v0.7's own
// `UserOperationEvent` whose userOpHash topic equals ours counts: a bundle carries other users' ops and logs, and v1
// counted those foreign logs (inventory S8).
// Moved from apps/api (credits/receipt.ts) so the agent SDKs read the same event the API charges by.
import { ENTRY_POINT } from './addresses.ts';
import { decodeEventLog, isAddressEqual, toEventSelector } from 'viem';
import { entryPoint07Abi } from 'viem/account-abstraction';
import type { Address, Hex } from 'viem';

const USER_OPERATION_EVENT = toEventSelector(
  'UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)',
);

export type UserOpOutcome = {
  readonly userOpHash: Hex;
  readonly sender: Address;
  readonly paymaster: Address;
  readonly success: boolean;
  /** Wei paid by the paymaster for this op (what NYKNYC's Pimlico balance spent). */
  readonly actualGasCost: bigint;
  readonly txHash: Hex;
};

/** The part of a receipt log this file reads (viem's `Log` fits). */
export type ReceiptLog = {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
  readonly transactionHash: Hex | null;
};

/** The outcome of `userOpHash` in this receipt's logs, or null if the receipt doesn't contain it. */
export function findUserOpOutcome(
  logs: readonly ReceiptLog[],
  userOpHash: Hex,
): UserOpOutcome | null {
  const matches = logs.filter(
    (log) =>
      isAddressEqual(log.address, ENTRY_POINT) &&
      log.topics[0] === USER_OPERATION_EVENT &&
      log.topics[1]?.toLowerCase() === userOpHash.toLowerCase(),
  );
  if (matches.length > 1) throw new Error('userOpHash appears twice in one receipt');
  const [log] = matches;
  if (log === undefined) return null;
  if (log.transactionHash === null) throw new Error('log without a transaction hash');
  const event = decodeEventLog({
    abi: entryPoint07Abi,
    eventName: 'UserOperationEvent',
    topics: [USER_OPERATION_EVENT, ...log.topics.slice(1)],
    data: log.data,
    strict: true,
  });
  return {
    userOpHash: event.args.userOpHash,
    sender: event.args.sender,
    paymaster: event.args.paymaster,
    success: event.args.success,
    actualGasCost: event.args.actualGasCost,
    txHash: log.transactionHash,
  };
}

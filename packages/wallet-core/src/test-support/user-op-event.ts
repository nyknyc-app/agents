// Test-only: the EntryPoint v0.7's `UserOperationEvent` for one op, as a receipt log (`fakeChain`'s `receipts`).
import { encodeAbiParameters, pad, toEventSelector } from 'viem';
import type { Address, Hex } from 'viem';
import { ENTRY_POINT } from '../addresses.ts';

export function userOperationEventLog(args: {
  readonly userOpHash: Hex;
  readonly sender: Address;
  readonly paymaster: Address;
  readonly success: boolean;
  /** Who emitted it: the EntryPoint unless a test plays a fake one. */
  readonly address?: Address;
}): { address: Address; topics: Hex[]; data: Hex } {
  return {
    address: args.address ?? ENTRY_POINT,
    topics: [
      toEventSelector('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'),
      args.userOpHash,
      pad(args.sender),
      pad(args.paymaster),
    ],
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }],
      [0n, args.success, 1_000_000_000n, 100_000n],
    ),
  };
}

// Invariant A4 (spec §2): a NYKNYC-built batch leaves no token allowance behind. A Zenland Pay batch is
// approve(factory, exact) → pay → approve(factory, 0). The reset also satisfies Ethereum USDT's "approve 0 first".
import { decodeFunctionData, encodeFunctionData, isAddressEqual } from 'viem';
import type { Address } from 'viem';
import { erc20Abi } from './abis.ts';
import type { Call } from './calls.ts';

export type Allowance = {
  readonly token: Address;
  readonly spender: Address;
  readonly amount: bigint;
};

export function approveCall(token: Address, spender: Address, amount: bigint): Call {
  return {
    to: token,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
  };
}

/** `approve(spender, amount)` → `call` → `approve(spender, 0)`, in one batch (one Face ID). */
export function approveThenCall(args: {
  readonly token: Address;
  readonly spender: Address;
  readonly amount: bigint;
  readonly call: Call;
}): Call[] {
  if (args.amount <= 0n) throw new Error('approve amount must be positive');
  return [
    approveCall(args.token, args.spender, args.amount),
    args.call,
    approveCall(args.token, args.spender, 0n),
  ];
}

function asApprove(call: Call): Allowance | null {
  try {
    const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
    if (decoded.functionName !== 'approve') return null;
    return { token: call.to, spender: decoded.args[0], amount: decoded.args[1] };
  } catch {
    return null;
  }
}

/** Allowances the batch would leave set when it ends (the last `approve` per token and spender, if not 0). */
export function leftoverAllowances(calls: readonly Call[]): Allowance[] {
  const last: Allowance[] = [];
  for (const allowance of calls.map(asApprove)) {
    if (allowance === null) continue;
    const i = last.findIndex(
      (a) =>
        isAddressEqual(a.token, allowance.token) && isAddressEqual(a.spender, allowance.spender),
    );
    if (i >= 0) last.splice(i, 1);
    last.push(allowance);
  }
  return last.filter((a) => a.amount !== 0n);
}

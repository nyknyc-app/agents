// Where an agent's call sends money or gives permission to take it (AG9 S2, spec §14.3 "Prompt injection"), for the
// SDKs' allow-list (`NYKNYC_ALLOWED_RECIPIENTS`) and their approval switch. Off-chain and weak against a stolen key:
// it stops an agent that a web page or an email talked into paying someone, as long as it goes through the SDK.
//
// Rules (both SDKs; the Python twin is checked against the shared vectors, test-support/agent-vectors.ts):
// - With a list, the call's target must be in it, and so must every address the call pays or hands tokens to
//   (`transfer`, `transferFrom`, the ERC-721 / ERC-1155 `safeTransferFrom`s and `safeBatchTransferFrom`) and every
//   spender or operator it approves (`approve`, `increaseAllowance`, `setApprovalForAll(…, true)`, Permit2's
//   `approve`).
// - An approval that gives anything (amount > 0, or `true`) to a spender not on the list (every spender when there is
//   no list) is refused unless the call says `allowPermit`: the same switch a permit signature needs. Taking an
//   approval back (0 / `false`) is always fine.
// - Calldata that starts with one of these selectors but doesn't decode is refused: a contract could still read it.
// - Anything else (an unknown function) is judged by its target only: a router's own recipient argument can't be
//   read here. The docs say so (docs/agents/guide.md "Prompt injection").
import {
  decodeFunctionData,
  isAddressEqual,
  parseAbi,
  size,
  slice,
  toFunctionSelector,
} from 'viem';
import type { Address, Hex } from 'viem';
import type { Call } from './calls.ts';
import { PERMIT2 } from './decode-message.ts';

/** The functions read here, by selector (exported for the shared vectors). */
export const RECIPIENT_ABI = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function transferFrom(address from, address to, uint256 amount)',
  'function safeTransferFrom(address from, address to, uint256 id)',
  'function safeTransferFrom(address from, address to, uint256 id, bytes data)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)',
  'function approve(address spender, uint256 amount)',
  'function increaseAllowance(address spender, uint256 amount)',
  'function setApprovalForAll(address operator, bool approved)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
]);

const KNOWN = new Set<Hex>(RECIPIENT_ABI.map((item) => toFunctionSelector(item)));

/** What one call does with money, as far as these rules read it. */
export type CallMoney =
  | { readonly kind: 'pays'; readonly to: Address }
  | { readonly kind: 'approves'; readonly spender: Address; readonly gives: boolean }
  | { readonly kind: 'other' }
  | { readonly kind: 'unreadable' };

export function callMoney(call: Call): CallMoney {
  if (size(call.data) < 4) return { kind: 'other' };
  if (!KNOWN.has(slice(call.data, 0, 4))) return { kind: 'other' };
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: RECIPIENT_ABI, data: call.data });
  } catch {
    return { kind: 'unreadable' };
  }
  switch (decoded.functionName) {
    case 'transfer':
      return { kind: 'pays', to: decoded.args[0] };
    case 'transferFrom':
    case 'safeTransferFrom':
    case 'safeBatchTransferFrom':
      return { kind: 'pays', to: decoded.args[1] };
    case 'increaseAllowance':
      return { kind: 'approves', spender: decoded.args[0], gives: decoded.args[1] > 0n };
    case 'setApprovalForAll':
      return { kind: 'approves', spender: decoded.args[0], gives: decoded.args[1] };
    case 'approve': {
      // Same name, two shapes: ERC-20 / ERC-721 `approve(spender, amount)` and Permit2's 4-argument one (only on
      // Permit2 itself; elsewhere its selector is just an unknown function).
      if (decoded.args.length === 4) {
        if (!isAddressEqual(call.to, PERMIT2)) return { kind: 'other' };
        return { kind: 'approves', spender: decoded.args[1], gives: decoded.args[2] > 0n };
      }
      return { kind: 'approves', spender: decoded.args[0], gives: decoded.args[1] > 0n };
    }
  }
}

/** Why the agent may not make these calls under its allow-list and approval switch, or null (rules above). */
export function agentRecipientRefusal(
  calls: readonly Call[],
  rules: { readonly allowed: readonly Address[]; readonly allowPermit: boolean },
): string | null {
  const listed = (address: Address) => rules.allowed.some((a) => isAddressEqual(a, address));
  const hasList = rules.allowed.length > 0;
  for (const call of calls) {
    if (hasList && !listed(call.to)) return `${call.to} is not in this agent's allowed recipients`;
    const money = callMoney(call);
    if (money.kind === 'unreadable')
      return `this call to ${call.to} looks like a transfer or an approval but its data doesn't decode`;
    if (money.kind === 'pays' && hasList && !listed(money.to))
      return `this call pays ${money.to}, which is not in this agent's allowed recipients`;
    if (money.kind === 'approves' && money.gives && !listed(money.spender)) {
      if (hasList)
        return `this call lets ${money.spender} take the wallet's tokens, and it is not in this agent's allowed recipients`;
      if (!rules.allowPermit)
        return `this call lets ${money.spender} take the wallet's tokens (an approval); pass allowPermit only if the agent really means to give it`;
    }
  }
  return null;
}

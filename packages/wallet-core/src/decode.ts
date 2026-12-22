// What the approval screen shows (spec §2, invariant T1): every call decoded here from the calldata, never a
// description sent by the API or the partner. Anything not recognised is shown as an unknown call, with its value.
import { decodeFunctionData, isAddressEqual, maxUint256, size, slice } from 'viem';
import type { Address, Hex } from 'viem';
import { KernelV3_3AccountAbi, erc20Abi, weightedValidatorAbi } from './abis.ts';
import { ENTRY_POINT, WEIGHTED_ECDSA_VALIDATOR, WEIGHTED_VALIDATOR } from './addresses.ts';
import type { Call } from './calls.ts';
import type { ChainConfig } from './chains.ts';
import {
  decodeModuleInstall,
  decodeValidationUninstall,
  decodeWordsValidatorCall,
  wordsContractRefusal,
} from './decode-words.ts';
import { decodeZenlandCall, isZenlandFactory } from './decode-zenland.ts';
import type { ZenlandDecodedCall } from './decode-zenland.ts';
import type { Guardian } from './guardians.ts';
import { tokenInfo } from './token-info.ts';
import type { TokenInfo } from './token-info.ts';
import { decodeValidatorData } from './validator-data.ts';
import type { ZenlandFacts } from './zenland.ts';

export type { TokenInfo } from './token-info.ts';

export type DecodedCall =
  | {
      readonly kind: 'native-transfer';
      readonly to: Address;
      readonly value: bigint;
      readonly symbol: string;
    }
  | {
      readonly kind: 'token-transfer';
      readonly token: TokenInfo;
      readonly to: Address;
      readonly amount: bigint;
    }
  | {
      readonly kind: 'token-approve';
      readonly token: TokenInfo;
      readonly spender: Address;
      readonly amount: bigint;
      /** Treat as "unlimited" (≥ 2^255): the screen warns, A4. */
      readonly unlimited: boolean;
      /** Set when the spender is this chain's Zenland factory (zenland.ts), the approval of a Pay batch. */
      readonly spenderName?: 'Zenland';
    }
  | {
      readonly kind: 'token-transfer-from';
      readonly token: TokenInfo;
      readonly from: Address;
      readonly to: Address;
      readonly amount: bigint;
    }
  /** `renew` on the wallet's validator with data that passed A3. */
  | { readonly kind: 'change-approvers'; readonly approvers: readonly Guardian[] }
  /**
   * Backup words (spec §6.3, N19), each only in the exact bytes backup-words.ts builds (decode-words.ts). Setup is
   * two calls: `words-recovery-action` (RecoveryAction as the `doRecovery` fallback, only the EntryPoint may call it)
   * and `words-setup` (the words validator with `helper` as only guardian). The app must still check that `helper`
   * is `helperAddress(words address it holds, wallet)`; `words-renew` the same for new words (B3).
   */
  | { readonly kind: 'words-recovery-action' }
  | { readonly kind: 'words-setup'; readonly helper: Address }
  | { readonly kind: 'words-renew'; readonly helper: Address }
  /** Cancel one recovery started with the words (B2: one veto stops one proposal). */
  | { readonly kind: 'words-veto'; readonly hash: Hex }
  /** Remove the words from the wallet on this chain: every pending recovery dies; never re-added there (B3). */
  | { readonly kind: 'words-remove' }
  /** Zenland v2 (decode-zenland.ts): only for the factory in zenland.ts and escrows it confirmed on-chain. */
  | ZenlandDecodedCall
  /** Must never be signed: shown in red, the Approve button disabled. */
  | { readonly kind: 'refused'; readonly to: Address; readonly reason: string }
  | {
      readonly kind: 'unknown';
      readonly to: Address;
      readonly value: bigint;
      readonly selector: Hex | null;
    };

const UNLIMITED_FROM = maxUint256 / 2n + 1n;

function decodeValidatorCall(call: Call): DecodedCall {
  try {
    const decoded = decodeFunctionData({ abi: weightedValidatorAbi, data: call.data });
    if (decoded.functionName !== 'renew' || call.value !== 0n) {
      return { kind: 'refused', to: call.to, reason: 'unexpected call to the wallet validator' };
    }
    return {
      kind: 'change-approvers',
      approvers: decodeValidatorData(decoded.args[0]).entries.map((e) => e.guardian),
    };
  } catch (error) {
    // A3: unsafe guardian sets (threshold 0, other weights, empty list) land here.
    return {
      kind: 'refused',
      to: call.to,
      reason: error instanceof Error ? error.message : 'undecodable validator call',
    };
  }
}

function decodeWalletCall(call: Call, ctx: DecodeContext): DecodedCall {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: KernelV3_3AccountAbi, data: call.data });
  } catch {
    return { kind: 'refused', to: call.to, reason: 'unknown call to the wallet itself' };
  }
  if (decoded.functionName === 'installModule')
    return decodeModuleInstall(call, decoded.args[1], decoded.args[2]);
  if (decoded.functionName === 'uninstallValidation') {
    const words = decodeValidationUninstall(call, ctx.wallet, decoded.args[0]);
    if (words !== null) return words;
  }
  // Any other call to the wallet itself (change the root validator, upgrade, `invalidateNonce`, `grantAccess`,
  // `uninstallModule`…) is refused for everyone at launch, the wallet app included (V13 M6): no NYKNYC flow builds
  // one, and several silently break ERC-1271 or the backup words while the home card still says "protected".
  return {
    kind: 'refused',
    to: call.to,
    reason: `this call changes the wallet itself (${decoded.functionName}); NYKNYC never signs it`,
  };
}

function decodeTokenCall(call: Call, chain: ChainConfig): DecodedCall | null {
  if (call.value !== 0n) return null;
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
  } catch {
    return null;
  }
  const token = tokenInfo(chain, call.to);
  switch (decoded.functionName) {
    case 'transfer':
      return { kind: 'token-transfer', token, to: decoded.args[0], amount: decoded.args[1] };
    case 'approve':
      return {
        kind: 'token-approve',
        token,
        spender: decoded.args[0],
        amount: decoded.args[1],
        unlimited: decoded.args[1] >= UNLIMITED_FROM,
        ...(isZenlandFactory(chain.chain.id, decoded.args[0]) ? { spenderName: 'Zenland' } : {}),
      };
    case 'transferFrom':
      return {
        kind: 'token-transfer-from',
        token,
        from: decoded.args[0],
        to: decoded.args[1],
        amount: decoded.args[2],
      };
    case 'allowance':
    case 'balanceOf':
    case 'decimals':
    case 'name':
    case 'symbol':
    case 'totalSupply':
      return null;
  }
}

export type DecodeContext = {
  readonly wallet: Address;
  readonly chain: ChainConfig;
  /**
   * The wallet's backup-words helper on this chain, read from the chain (`readWordsHelper`), never from the API; null
   * or omitted where the words aren't set up. Calls to it are refused.
   */
  readonly wordsHelper?: Address | null;
  /**
   * Zenland facts read on-chain for these calls (`readZenlandFacts`): which targets are escrows, and where an offer or
   * order will create its escrow. Omitted: escrow calls show as unknown calls, the escrow address as "not read".
   */
  readonly zenland?: ZenlandFacts | undefined;
};

export function decodeCall(call: Call, ctx: DecodeContext): DecodedCall {
  if (isAddressEqual(call.to, WEIGHTED_VALIDATOR)) return decodeValidatorCall(call);
  if (isAddressEqual(call.to, WEIGHTED_ECDSA_VALIDATOR)) return decodeWordsValidatorCall(call);
  if (isAddressEqual(call.to, ctx.wallet)) return decodeWalletCall(call, ctx);
  // The EntryPoint keeps the wallet's nonces and deposit: `incrementNonce` on the backup-words key would make a
  // pending recovery impossible to complete, `withdrawTo` takes the deposit. Nothing NYKNYC does calls it (V13
  // finding 4).
  if (isAddressEqual(call.to, ENTRY_POINT))
    return {
      kind: 'refused',
      to: call.to,
      reason: "this call changes the wallet's EntryPoint nonce or deposit",
    };
  const refusal = wordsContractRefusal(call, ctx.wordsHelper ?? null);
  if (refusal !== null) return { kind: 'refused', to: call.to, reason: refusal };
  const zenland = decodeZenlandCall(call, ctx);
  if (zenland !== null) return zenland;
  if (size(call.data) === 0) {
    return {
      kind: 'native-transfer',
      to: call.to,
      value: call.value,
      symbol: ctx.chain.chain.nativeCurrency.symbol,
    };
  }
  return (
    decodeTokenCall(call, ctx.chain) ?? {
      kind: 'unknown',
      to: call.to,
      value: call.value,
      selector: size(call.data) >= 4 ? slice(call.data, 0, 4) : null,
    }
  );
}

export function decodeCalls(calls: readonly Call[], ctx: DecodeContext): DecodedCall[] {
  return calls.map((call) => decodeCall(call, ctx));
}

/**
 * Why a partner (any site using the connector) may not ask for this call, or null if it may. Approver changes and
 * the backup words come only from the wallet app itself on app.nyknyc.app; refused calls never go through.
 */
export function partnerRefusal(decoded: DecodedCall): string | null {
  switch (decoded.kind) {
    case 'refused':
      return decoded.reason;
    case 'change-approvers':
      return 'only the NYKNYC app can change who approves for this wallet';
    case 'words-recovery-action':
    case 'words-setup':
    case 'words-renew':
    case 'words-remove':
      return 'only the NYKNYC app can change the backup words';
    case 'words-veto':
      return 'only the NYKNYC app can cancel a recovery';
    case 'native-transfer':
    case 'token-transfer':
    case 'token-approve':
    case 'token-transfer-from':
    case 'zenland-accept-offer':
    case 'zenland-create-order':
    case 'zenland-publish-offer':
    case 'zenland-offer-status':
    case 'zenland-escrow':
    case 'unknown':
      return null;
  }
}

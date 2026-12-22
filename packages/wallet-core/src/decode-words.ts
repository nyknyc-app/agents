// Decoding of the backup-words calls (spec §6.3, N19) for the approval screen. Every kind is recognised only when its
// bytes are exactly what backup-words.ts builds (decode, re-encode, compare): anything else that touches the words
// validator, RecoveryAction, the wallet's helper or the words' validation id is refused. Partners can never ask for
// any of these kinds (`partnerRefusal` in decode.ts): only the wallet app on app.nyknyc.app sets up, renews, vetoes
// or removes the words.
import { decodeAbiParameters, decodeFunctionData, isAddressEqual, isHex, size, slice } from 'viem';
import type { Address, Hex } from 'viem';
import { RECOVERY_ACTION, WEIGHTED_ECDSA_VALIDATOR } from './addresses.ts';
import {
  WORDS_VALIDATION_ID,
  installRecoveryActionData,
  installWordsValidatorData,
  removeWordsCall,
  renewWordsCall,
  vetoRecoveryCall,
  weightedEcdsaValidatorAbi,
} from './backup-words.ts';
import type { Call } from './calls.ts';
import type { DecodedCall } from './decode.ts';

const sameBytes = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

const refused = (to: Address, reason: string): DecodedCall => ({ kind: 'refused', to, reason });

/** A call to the words validator itself: `veto` and `renew` in their exact form, nothing else. */
export function decodeWordsValidatorCall(call: Call): DecodedCall {
  const reason = 'this call changes how the wallet can be recovered';
  if (call.value !== 0n) return refused(call.to, reason);
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: weightedEcdsaValidatorAbi, data: call.data });
  } catch {
    return refused(call.to, reason);
  }
  if (decoded.functionName === 'veto') {
    const hash = decoded.args[0];
    if (sameBytes(vetoRecoveryCall(hash).data, call.data)) return { kind: 'words-veto', hash };
  }
  if (decoded.functionName === 'renew') {
    const helper = decoded.args[0][0];
    if (helper !== undefined && sameBytes(renewWordsCall(helper).data, call.data))
      return { kind: 'words-renew', helper };
  }
  return refused(call.to, reason);
}

/** The helper `installModule(1, WeightedECDSAValidator, …)` names, or null when the bytes aren't the exact setup. */
function setupHelper(data: Hex, initData: Hex): Address | null {
  try {
    if (size(initData) < 20) return null;
    const [validatorData] = decodeAbiParameters(
      [{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' }],
      slice(initData, 20),
    );
    const [guardians] = decodeAbiParameters(
      [{ type: 'address[]' }, { type: 'uint24[]' }, { type: 'uint24' }, { type: 'uint48' }],
      validatorData,
    );
    const helper = guardians[0];
    if (helper === undefined || !sameBytes(installWordsValidatorData(helper), data)) return null;
    return helper;
  } catch {
    return null;
  }
}

/**
 * `installModule` on the wallet: only the two setup installs, byte for byte. A module can act for the wallet
 * (executor), sign for it (validator) or run on every call (hook, fallback): no other install is ever signed.
 */
export function decodeModuleInstall(call: Call, module: Address, initData: Hex): DecodedCall {
  const reason = 'installing a module can give the wallet away';
  if (call.value !== 0n || !isHex(initData)) return refused(call.to, reason);
  if (isAddressEqual(module, RECOVERY_ACTION) && sameBytes(installRecoveryActionData(), call.data))
    return { kind: 'words-recovery-action' };
  if (isAddressEqual(module, WEIGHTED_ECDSA_VALIDATOR)) {
    const helper = setupHelper(call.data, initData);
    if (helper !== null) return { kind: 'words-setup', helper };
  }
  return refused(call.to, reason);
}

/**
 * `uninstallValidation` of the words' validation id: only the exact `removeWordsCall`. Null for any other id: decode.ts
 * refuses it like every other call to the wallet itself (V13 M6).
 */
export function decodeValidationUninstall(
  call: Call,
  wallet: Address,
  vId: Hex,
): DecodedCall | null {
  if (!sameBytes(vId, WORDS_VALIDATION_ID)) return null;
  if (call.value === 0n && sameBytes(removeWordsCall(wallet).data, call.data))
    return { kind: 'words-remove' };
  return refused(call.to, 'this call changes how the wallet can be recovered');
}

/** Why a call to a backup-words contract other than the validator must never be signed, or null. */
export function wordsContractRefusal(call: Call, wordsHelper: Address | null): string | null {
  if (isAddressEqual(call.to, RECOVERY_ACTION))
    return 'this call changes how the wallet can be recovered';
  if (wordsHelper !== null && isAddressEqual(call.to, wordsHelper))
    return "this call goes to the wallet's backup-words account";
  return null;
}

// Backup-words recovery (PLAN N19, spec §6, V9 part 4). The 12 words give an EOA key that owns a helper account (a
// Kernel 3.3 with the ZeroDev ECDSA validator as root). The wallet carries ZeroDev's WeightedECDSAValidator with the
// helper as its only guardian, a 3-day delay, and `doRecovery` (ZeroDev's RecoveryAction, a delegatecall fallback only
// the EntryPoint may call) as the only selector it may reach. Bytes = contracts/test/fork/lib/BackupWordsEncoding.sol,
// proved by contracts/test/fork/BackupWords.t.sol on 5 chains (findings B1–B5: docs/spec/backup-words.md).
//
// Invariants:
// - The guardian is the helper, never the words address (B1: the validator signs ERC-1271 for EOA guardians at once).
// - Recovery callData only from `wordsRecoveryCallData` (A3 through validator-data.ts): the validator completes
//   whatever the helper approved, threshold 0 included.
// - The words never leave the browser; the API may store the helper address and proposals, never the words or key.
import { Mnemonic } from 'ox';
import {
  concat,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import { KernelFactoryStakerAbi, KernelV3_3AccountAbi } from './abis.ts';
import {
  ECDSA_VALIDATOR,
  FACTORY_STAKER,
  KERNEL_FACTORY,
  KERNEL_PROXY_INIT_CODE_HASH,
  RECOVERY_ACTION,
  WEIGHTED_ECDSA_VALIDATOR,
  WEIGHTED_VALIDATOR,
} from './addresses.ts';
import { encodeExecute } from './calls.ts';
import { readNonce } from './user-op.ts';
import type { Call } from './calls.ts';
import type { Guardian } from './guardians.ts';
import {
  BACKUP_WORDS_COUNT,
  BACKUP_WORDS_GUARDIAN_WEIGHT,
  BACKUP_WORDS_HELPER_SALT_DOMAIN,
  BACKUP_WORDS_PATH,
  BACKUP_WORDS_THRESHOLD,
  RECOVERY_DELAY_SECONDS,
} from './invariants.ts';
import { decodeValidatorData, encodeValidatorData } from './validator-data.ts';

/** `doRecovery(address,bytes)` on RecoveryAction: the only selector the words validator may reach. */
export const DO_RECOVERY_SELECTOR: Hex = toFunctionSelector('doRecovery(address,bytes)');

export const MODULE_TYPE_VALIDATOR = 1n;
export const MODULE_TYPE_FALLBACK = 3n;

/** Kernel ValidationId of the words validator: type 0x01 ‖ address (21 B). */
export const WORDS_VALIDATION_ID: Hex = concat(['0x01', WEIGHTED_ECDSA_VALIDATOR]);

/** WeightedECDSAValidator (Kernel `v3.3` source, Sourcify full match): what the wallet, the helper and the app use. */
export const weightedEcdsaValidatorAbi = parseAbi([
  'function approve(bytes32 callDataAndNonceHash, address kernel)',
  'function veto(bytes32 callDataAndNonceHash)',
  'function renew(address[] guardians, uint24[] weights, uint24 threshold, uint48 delay) payable',
  'function weightedStorage(address kernel) view returns (uint24 totalWeight, uint24 threshold, uint48 delay, address firstGuardian)',
  'function proposalStatus(bytes32 callDataAndNonceHash, address kernel) view returns (uint8 status, uint48 validAfter)',
]);

const recoveryActionAbi = parseAbi(['function doRecovery(address validator, bytes data)']);
const kernelValidationAbi = parseAbi([
  'function uninstallValidation(bytes21 vId, bytes deinitData, bytes hookDeinitData) payable',
  'function validationConfig(bytes21 vId) view returns ((uint32 nonce, address hook))',
  'function validNonceFrom() view returns (uint32)',
  'function isAllowedSelector(bytes21 vId, bytes4 selector) view returns (bool)',
  'function selectorConfig(bytes4 selector) view returns ((address hook, address target, bytes1 callType))',
]);

/** Kernel `v3.3` `Constants.sol`: a validation installed without a hook, and a fallback only the EntryPoint may call. */
const HOOK_MODULE_INSTALLED: Address = '0x0000000000000000000000000000000000000001';
const HOOK_ONLY_ENTRYPOINT: Address = '0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF';
const CALLTYPE_DELEGATECALL: Hex = '0xff';

// --- the words ---

export class BackupWordsError extends Error {
  override readonly name = 'BackupWordsError';
}

/** 12 new words (128 bits from the browser's CSPRNG). Shown once; never sent anywhere. */
export function newBackupWords(): string {
  return Mnemonic.random(Mnemonic.english, { strength: 128 });
}

/** Words as the user typed them → the canonical phrase, or `BackupWordsError` (count, unknown word, checksum). */
export function parseBackupWords(input: string): string {
  const words = input.trim().toLowerCase().split(/\s+/u);
  if (words.length !== BACKUP_WORDS_COUNT)
    throw new BackupWordsError(
      `expected ${String(BACKUP_WORDS_COUNT)} words, got ${String(words.length)}`,
    );
  const phrase = words.join(' ');
  if (!Mnemonic.validate(phrase, Mnemonic.english))
    throw new BackupWordsError('these words are not a valid backup (a word is wrong or missing)');
  return phrase;
}

/** The words' private key at `m/44'/60'/0'/0/0`. Keep it in memory only while signing the start. */
export function backupWordsPrivateKey(words: string): Hex {
  return Mnemonic.toPrivateKey(parseBackupWords(words), { path: BACKUP_WORDS_PATH, as: 'Hex' });
}

// --- the helper account ---

export function helperSalt(wallet: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'string' }, { type: 'address' }],
      [BACKUP_WORDS_HELPER_SALT_DOMAIN, wallet],
    ),
  );
}

/** Helper `initialize`: root = ZeroDev ECDSA validator owned by the words address (its install data = 20 bytes). */
export function helperInitializeCall(wordsAddress: Address): Hex {
  return encodeFunctionData({
    abi: KernelV3_3AccountAbi,
    functionName: 'initialize',
    args: [concat(['0x01', ECDSA_VALIDATOR]), zeroAddress, wordsAddress, '0x', []],
  });
}

/** userOp `factoryData` for the helper's first userOp (the recovery start), `factory` = FactoryStaker. */
export function helperFactoryData(wordsAddress: Address, wallet: Address): Hex {
  return encodeFunctionData({
    abi: KernelFactoryStakerAbi,
    functionName: 'deployWithFactory',
    args: [KERNEL_FACTORY, helperInitializeCall(wordsAddress), helperSalt(wallet)],
  });
}

export const HELPER_FACTORY: Address = FACTORY_STAKER;

/**
 * The words address inside a helper's `factoryData`, only when the bytes are exactly `helperFactoryData(words,
 * wallet)` and deploy `helper` (V13 M2: the API no longer stores the words address; it reads it from the start's own
 * factory data and checks it). Null for any other bytes.
 */
export function helperWordsAddress(
  factoryData: Hex,
  wallet: Address,
  helper: Address,
): Address | null {
  try {
    const outer = decodeFunctionData({ abi: KernelFactoryStakerAbi, data: factoryData });
    if (outer.functionName !== 'deployWithFactory') return null;
    const inner = decodeFunctionData({ abi: KernelV3_3AccountAbi, data: outer.args[1] });
    if (inner.functionName !== 'initialize') return null;
    const words = inner.args[2];
    if (typeof words !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(words)) return null;
    const wordsAddress = getAddress(words);
    if (helperFactoryData(wordsAddress, wallet).toLowerCase() !== factoryData.toLowerCase())
      return null;
    return isAddressEqual(helperAddress(wordsAddress, wallet), helper) ? wordsAddress : null;
  } catch {
    return null;
  }
}

/** The helper's address, offline, the way KernelFactory computes it. Same on every chain. */
export function helperAddress(wordsAddress: Address, wallet: Address): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: KERNEL_FACTORY,
    salt: keccak256(concat([helperInitializeCall(wordsAddress), helperSalt(wallet)])),
    bytecodeHash: KERNEL_PROXY_INIT_CODE_HASH,
  });
}

// --- setup (one Face ID per chain) ---

/** WeightedECDSAValidator `onInstall` data: [helper], [1], threshold 1, 3 days. */
export function wordsValidatorData(helper: Address): Hex {
  return encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint24[]' }, { type: 'uint24' }, { type: 'uint48' }],
    [[helper], [BACKUP_WORDS_GUARDIAN_WEIGHT], BACKUP_WORDS_THRESHOLD, RECOVERY_DELAY_SECONDS],
  );
}

/** `installModule(3, RecoveryAction, selector ‖ hook 0 (only the EntryPoint) ‖ abi.encode(0xff delegatecall, ""))`. */
export function installRecoveryActionData(): Hex {
  return encodeFunctionData({
    abi: KernelV3_3AccountAbi,
    functionName: 'installModule',
    args: [
      MODULE_TYPE_FALLBACK,
      RECOVERY_ACTION,
      concat([
        DO_RECOVERY_SELECTOR,
        zeroAddress,
        encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes' }], ['0xff', '0x']),
      ]),
    ],
  });
}

/** `installModule(1, WeightedECDSAValidator, hook 0 ‖ abi.encode(validatorData, "", doRecovery selector))`. */
export function installWordsValidatorData(helper: Address): Hex {
  return encodeFunctionData({
    abi: KernelV3_3AccountAbi,
    functionName: 'installModule',
    args: [
      MODULE_TYPE_VALIDATOR,
      WEIGHTED_ECDSA_VALIDATOR,
      concat([
        zeroAddress,
        encodeAbiParameters(
          [{ type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' }],
          [wordsValidatorData(helper), '0x', DO_RECOVERY_SELECTOR],
        ),
      ]),
    ],
  });
}

/** The setup batch: both installs, as calls from the wallet to itself (`encodeExecute` makes it a batch). */
export function backupWordsSetupCalls(wallet: Address, helper: Address): readonly Call[] {
  return [
    { to: wallet, value: 0n, data: installRecoveryActionData() },
    { to: wallet, value: 0n, data: installWordsValidatorData(helper) },
  ];
}

/** New words on a chain (`renew` to a new helper). Safe only while the old helper has no code there (B3). */
export function renewWordsCall(newHelper: Address): Call {
  return {
    to: WEIGHTED_ECDSA_VALIDATOR,
    value: 0n,
    data: encodeFunctionData({
      abi: weightedEcdsaValidatorAbi,
      functionName: 'renew',
      args: [
        [newHelper],
        [BACKUP_WORDS_GUARDIAN_WEIGHT],
        BACKUP_WORDS_THRESHOLD,
        RECOVERY_DELAY_SECONDS,
      ],
    }),
  };
}

// --- recovery ---

/**
 * EntryPoint nonce key of the words validator: mode 0x00 ‖ type 0x01 ‖ validator (20 B) ‖ `key` (2 B). Kernel ignores
 * the 2-byte key (B2); the app uses key 0. The full nonce = (key << 64) | the EntryPoint's sequence for it.
 */
export function wordsNonceKey(key = 0): bigint {
  if (!Number.isInteger(key) || key < 0 || key > 0xffff)
    throw new Error('nonce key must fit in 2 bytes');
  return (1n << 176n) | (BigInt(WEIGHTED_ECDSA_VALIDATOR) << 16n) | BigInt(key);
}

/** Kernel nonce key without its mode byte and 2-byte key: type 0x01 ‖ words validator (21 bytes). */
const WORDS_VALIDATION_KEY = wordsNonceKey() >> 16n;
const VALIDATION_MASK = (1n << 168n) - 1n;

/**
 * Whether a full userOp nonce goes to the words validator. Only the type and validator bytes of the key count: Kernel
 * ignores the 2-byte key and the mode byte here (B2), so whoever holds the words may complete on any of 65,536 keys.
 * Used by the watcher (completions), the API (sponsoring a completion) and the app (banner).
 */
export function isWordsNonce(nonce: bigint): boolean {
  return ((nonce >> 80n) & VALIDATION_MASK) === WORDS_VALIDATION_KEY;
}

/**
 * The recovery userOp's callData: re-initialise the root WeightedValidator with `newGuardians` (the new passkey +
 * the approvers kept, re-read on-chain). A3 is enforced by `encodeValidatorData`.
 */
export function wordsRecoveryCallData(newGuardians: readonly Guardian[]): Hex {
  return encodeFunctionData({
    abi: recoveryActionAbi,
    functionName: 'doRecovery',
    args: [WEIGHTED_VALIDATOR, encodeValidatorData(newGuardians)],
  });
}

/**
 * Recovery callData → the new guardian list, only when the bytes are exactly what `wordsRecoveryCallData` builds for
 * that list (A3 and canonical form through `decodeValidatorData`). Throws otherwise. The API checks a completion
 * with it before paying for it; nothing else is ever accepted as recovery data.
 */
export function decodeWordsRecoveryCallData(callData: Hex): readonly Guardian[] {
  const decoded = decodeFunctionData({ abi: recoveryActionAbi, data: callData });
  const [validator, data] = decoded.args;
  if (!isAddressEqual(validator, WEIGHTED_VALIDATOR))
    throw new BackupWordsError('recovery data must re-initialise the WeightedValidator');
  const guardians = decodeValidatorData(data).entries.map((e) => e.guardian);
  if (wordsRecoveryCallData(guardians).toLowerCase() !== callData.toLowerCase())
    throw new BackupWordsError('recovery callData is not in canonical form');
  return guardians;
}

/** What the helper approves and a passkey vetoes: keccak256(abi.encode(wallet, callData, nonce)). */
export function proposalHash(args: {
  readonly wallet: Address;
  readonly callData: Hex;
  readonly nonce: bigint;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'bytes' }, { type: 'uint256' }],
      [args.wallet, args.callData, args.nonce],
    ),
  );
}

/** The helper's call that starts a recovery (one userOp of the helper, signed by the words key). */
export function approveRecoveryCall(hash: Hex, wallet: Address): Call {
  return {
    to: WEIGHTED_ECDSA_VALIDATOR,
    value: 0n,
    data: encodeFunctionData({
      abi: weightedEcdsaValidatorAbi,
      functionName: 'approve',
      args: [hash, wallet],
    }),
  };
}

/** The helper userOp's callData for a start: Kernel `execute` of the one `approve` call. */
export function startRecoveryCallData(hash: Hex, wallet: Address): Hex {
  return encodeExecute([approveRecoveryCall(hash, wallet)]);
}

/**
 * Stub signature for gas estimation of a helper userOp (root = ZeroDev ECDSA validator, so a bare 65-byte ECDSA
 * signature that recovers to nobody; the validator answers "invalid" without reverting). Never sent on-chain.
 */
export const HELPER_STUB_SIGNATURE: Hex = `0x${'f'.repeat(31)}0${'0'.repeat(32)}7${'a'.repeat(63)}1c`;

/** The completing userOp carries no signature (B5: with a paymaster the validator checks only the proposal). */
export const COMPLETION_SIGNATURE: Hex = '0x';

/** The wallet's call that cancels one recovery (signed by any passkey). */
export function vetoRecoveryCall(hash: Hex): Call {
  return {
    to: WEIGHTED_ECDSA_VALIDATOR,
    value: 0n,
    data: encodeFunctionData({
      abi: weightedEcdsaValidatorAbi,
      functionName: 'veto',
      args: [hash],
    }),
  };
}

/** Removes the words from the wallet on this chain: every pending proposal dies (B2). Never re-add here after (B3). */
export function removeWordsCall(wallet: Address): Call {
  return {
    to: wallet,
    value: 0n,
    data: encodeFunctionData({
      abi: kernelValidationAbi,
      functionName: 'uninstallValidation',
      args: [WORDS_VALIDATION_ID, '0x', '0x'],
    }),
  };
}

// --- reading the chain (home card, banner) ---

export type ProposalState = 'none' | 'approved' | 'rejected' | 'executed';
const PROPOSAL_STATES: readonly ProposalState[] = ['none', 'approved', 'rejected', 'executed'];

export async function readProposal(
  client: PublicClient,
  wallet: Address,
  hash: Hex,
): Promise<{ readonly state: ProposalState; readonly validAfter: number }> {
  const [status, validAfter] = await client.readContract({
    address: WEIGHTED_ECDSA_VALIDATOR,
    abi: weightedEcdsaValidatorAbi,
    functionName: 'proposalStatus',
    args: [hash, wallet],
  });
  const state = PROPOSAL_STATES[status];
  if (state === undefined) throw new Error(`unknown proposal status ${String(status)}`);
  return { state, validAfter };
}

/** Whether this chain's wallet has the words set up with exactly this helper as the only guardian. */
export async function readWordsGuardian(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<Address | null> {
  const [totalWeight, threshold, delay, firstGuardian] = await client.readContract({
    address: WEIGHTED_ECDSA_VALIDATOR,
    abi: weightedEcdsaValidatorAbi,
    functionName: 'weightedStorage',
    args: [wallet],
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  if (
    totalWeight !== BACKUP_WORDS_GUARDIAN_WEIGHT ||
    threshold !== BACKUP_WORDS_THRESHOLD ||
    delay !== RECOVERY_DELAY_SECONDS
  )
    return null;
  return firstGuardian;
}

/**
 * The helper ran a userOp through NYKNYC's path (V13 M2): its EntryPoint nonce on key 0, the key every start the app
 * builds uses (`startDraft`), is past 0. Anyone can deploy a helper (the factory is open), but only the words can make
 * it run an op, so this can't be faked. It is only a yes: Kernel ignores the identifier bytes of a root nonce, so
 * whoever holds the words can run the helper on another key and leave key 0 at 0 (`BackupWords.t.sol` M2 tests).
 */
export async function readHelperRan(
  client: PublicClient,
  helper: Address,
  blockNumber?: bigint,
): Promise<boolean> {
  return (await readNonce(client, helper, blockNumber)) > 0n;
}

/**
 * The words validator was ever installed on this wallet on this chain (V13 M2). Kernel keeps the install's
 * `validationConfig` nonce after an uninstall (only the hook goes back to 0), so 0 = never: no helper was ever its
 * guardian there, so no helper can have approved anything for this wallet there (`approve` needs a guardian, and only
 * the wallet itself can make one). False for a wallet without code (`validationConfig` of nothing reads as zero).
 */
export async function readWordsEverInstalled(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<boolean> {
  const code = await client.getCode({
    address: wallet,
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  if (code === undefined || code === '0x') return false;
  const config = await client.readContract({
    address: wallet,
    abi: kernelValidationAbi,
    functionName: 'validationConfig',
    args: [WORDS_VALIDATION_ID],
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  return config.nonce !== 0;
}

/**
 * What stops the words from recovering this wallet on this chain although the words validator lists a guardian
 * (V13 M6). Kernel keeps the validator's own storage apart from its wiring, and the wallet itself (its root key) can
 * change the wiring without touching the guardian: `invalidateNonce` past the words' install nonce, `grantAccess(words,
 * doRecovery, false)`, or another `doRecovery` fallback (`uninstallModule(3, …)`, an install over it). Each makes the
 * completion fail while `weightedStorage` still names the helper. NYKNYC never signs any of them (decode.ts refuses
 * every other call to the wallet itself); this read is how the app notices one anyway.
 */
export type WordsWiringProblem =
  /** `validationConfig(words).hook` isn't "installed, no hook" (Kernel `HOOK_MODULE_INSTALLED`). */
  | 'not-installed'
  /** Its install nonce is below `validNonceFrom`: Kernel refuses every op the words validator signs. */
  | 'nonce-invalidated'
  /** `isAllowedSelector(words, doRecovery)` is false: Kernel refuses the completion's callData. */
  | 'not-allowed'
  /** `selectorConfig(doRecovery)` isn't RecoveryAction by delegatecall, callable only by the EntryPoint. */
  | 'fallback-changed';

/** Null when the words validator is wired exactly as `backupWordsSetupCalls` left it, read at one block. */
export async function readWordsWiring(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<WordsWiringProblem | null> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const read = { address: wallet, abi: kernelValidationAbi, ...at } as const;
  const [config, validFrom, allowed, fallback] = await Promise.all([
    client.readContract({ ...read, functionName: 'validationConfig', args: [WORDS_VALIDATION_ID] }),
    client.readContract({ ...read, functionName: 'validNonceFrom' }),
    client.readContract({
      ...read,
      functionName: 'isAllowedSelector',
      args: [WORDS_VALIDATION_ID, DO_RECOVERY_SELECTOR],
    }),
    client.readContract({ ...read, functionName: 'selectorConfig', args: [DO_RECOVERY_SELECTOR] }),
  ]);
  if (!isAddressEqual(config.hook, HOOK_MODULE_INSTALLED)) return 'not-installed';
  if (config.nonce < validFrom) return 'nonce-invalidated';
  if (!allowed) return 'not-allowed';
  if (
    !isAddressEqual(fallback.hook, HOOK_ONLY_ENTRYPOINT) ||
    !isAddressEqual(fallback.target, RECOVERY_ACTION) ||
    fallback.callType.toLowerCase() !== CALLTYPE_DELEGATECALL
  )
    return 'fallback-changed';
  return null;
}

/**
 * The words validator's guardian on this chain, whatever its settings, or null when none: the approval screen refuses
 * every call to it (decode.ts `wordsHelper`). Read from the chain, never from the API.
 */
export async function readWordsHelper(
  client: PublicClient,
  wallet: Address,
  blockNumber?: bigint,
): Promise<Address | null> {
  const [, , , firstGuardian] = await client.readContract({
    address: WEIGHTED_ECDSA_VALIDATOR,
    abi: weightedEcdsaValidatorAbi,
    functionName: 'weightedStorage',
    args: [wallet],
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  return isAddressEqual(firstGuardian, zeroAddress) ? null : firstGuardian;
}

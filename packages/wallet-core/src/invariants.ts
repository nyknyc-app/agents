// Values that encode product decisions (PLAN.md N16, N15; docs/spec.md §1.2, §5, §6). They are constants, not config:
// changing one is a spec change, and it needs the owner.

/**
 * Passkeys are always created and used with this rpId (N16). Never derive it from the page's hostname (v1 bug), and
 * never use `nyknyc.app`: every `*.nyknyc.app` host could then use the passkey (spec §5, T3).
 */
export const PASSKEY_RP_ID = 'app.nyknyc.app';

/**
 * The testnet site's rpId (N21: NYKNYC launches as a test on new.nyknyc.app first). Its own host, as
 * spec §5's staging rule says: never a parent domain, so neither site can use the other's passkeys (browsers allow a
 * page only its own host or a parent as rpId; these two are siblings). Test wallets are never mainnet wallets.
 */
export const TESTNET_PASSKEY_RP_ID = 'new.nyknyc.app';

/** The only rpIds a NYKNYC passkey may have. A page uses exactly one of them (apps/web `shared/rp-id.ts`). */
export const PASSKEY_RP_IDS = [PASSKEY_RP_ID, TESTNET_PASSKEY_RP_ID] as const;
export type PasskeyRpId = (typeof PASSKEY_RP_IDS)[number];

/** The rpId of a deployment by the chains it serves: the mainnet site, or the testnet site (N21). */
export function passkeyRpIdFor(chains: 'mainnets' | 'testnets'): PasskeyRpId {
  return chains === 'testnets' ? TESTNET_PASSKEY_RP_ID : PASSKEY_RP_ID;
}

/** The WeightedValidator threshold and the weight of every guardian (spec A2, A3). Threshold 0 accepts any signature. */
export const GUARDIAN_THRESHOLD = 100;
export const GUARDIAN_WEIGHT = 100;

/**
 * A recovery with the backup words completes only this long after it started; any passkey can cancel before (spec S7,
 * §6.2, N19). It is the delay of the backup-words validator.
 */
export const RECOVERY_DELAY_SECONDS = 3 * 24 * 60 * 60;

/**
 * The least `callGasLimit` a recovery's completion is quoted and sent with (V13 part 3, M1). The words validator marks
 * the proposal used in validation, before the call runs: a completion that runs out of gas uses the recovery up and the
 * keys stay. Pimlico's estimate is the smallest limit that passed its simulation, so the API asks for this instead
 * (Pimlico keeps a non-zero limit it is given). Measured on forks of all 5 chains (`BackupWords.t.sol`
 * `test_M1_completionCallGasFloor`; `COMPLETION_MIN_CALL_GAS` in `BackupWordsEncoding.sol` must be equal): one new key
 * (what the app sends) needs 57,611 gas and writes 1 fresh slot; under Amsterdam (+88k per fresh slot,
 * docs/spec/pimlico-sepolia.md) that is ~146k, ×2 ≈ 291k. Each further key: 178,099 gas and 6 fresh slots for two keys
 * (~706k under Amsterdam), so +700k per key beyond the first. Unused call gas costs 10 % (EntryPoint v0.7).
 */
export const COMPLETION_MIN_CALL_GAS = 300_000n;
export const COMPLETION_CALL_GAS_PER_EXTRA_KEY = 700_000n;

/** The completion's call gas for a recovery to `newKeyCount` keys (≥ 1). */
export function completionCallGas(newKeyCount: number): bigint {
  if (!Number.isInteger(newKeyCount) || newKeyCount < 1) throw new Error('a recovery needs a key');
  return COMPLETION_MIN_CALL_GAS + COMPLETION_CALL_GAS_PER_EXTRA_KEY * BigInt(newKeyCount - 1);
}

/** Backup words (N19, spec §6.2): 12 BIP-39 words = 128 bits, key at the standard path. */
export const BACKUP_WORDS_COUNT = 12;
export const BACKUP_WORDS_PATH = "m/44'/60'/0'/0/0";

/**
 * Domain string of the backup-words helper's salt (spec §6.2): `keccak256(abi.encode(domain, wallet))`. Changing it moves
 * every helper, and a wallet set up with the old one could only be recovered with the old salt.
 */
export const BACKUP_WORDS_HELPER_SALT_DOMAIN = 'nyknyc.v2.backup-words';

/**
 * The backup-words validator's only guardian is the helper, weight 1, threshold 1 (spec §6.2). Never the words key
 * itself: the validator would sign ERC-1271 for it with no delay (V9 part 4, B1). Never an EOA guardian and never a
 * threshold > 1 either: `approveWithSig` records a vote for any EOA and counts it once that EOA becomes a guardian,
 * with `validAfter` 0, so an EOA guardian could complete at once with no helper op (V13 M7).
 */
export const BACKUP_WORDS_GUARDIAN_WEIGHT = 1;
export const BACKUP_WORDS_THRESHOLD = 1;

/**
 * Domain string inside every wallet salt (spec §1.1): `keccak256(abi.encode("nyknyc.v2", accountId, walletIndex))`.
 * Changing it changes the address of every wallet not yet deployed, and splits deployed ones across chains (A1).
 */
export const WALLET_SALT_DOMAIN = 'nyknyc.v2';

/**
 * The most keys a wallet's list may hold (invariant E2, spec §14.1): the popup's A1 catch-up limit (§9.3) and the
 * API's passkeys per wallet. An agent wallet (agent key + the owner's keys) must fit too.
 */
export const MAX_GUARDIANS = 10;

/**
 * Key path of a words wallet's 12 words (spec §14.2 step 3). Not the standard `m/44'/60'/0'/0/0` on purpose: words
 * typed into MetaMask or another wallet show an unrelated empty address there and don't hand that wallet the signer
 * key, which would then answer `personal_sign` requests on any site (T5, T19).
 */
export const WORDS_WALLET_PATH = "m/44'/60'/0'/0/1717";

/**
 * A words wallet's password (spec §14.2 step 4–5): at least 12 characters, and the 16-byte entropy kept in the browser
 * under AES-256-GCM with a key from PBKDF2-HMAC-SHA256 at this count (OWASP 2023's figure for SHA-256). The password
 * only slows down someone who copied the record; lowering either number weakens every stored record.
 */
export const WORDS_PASSWORD_MIN_LENGTH = 12;
export const WORDS_KDF_ITERATIONS = 600_000;

/**
 * Domain string of an agent wallet's salt (spec §14.3): `keccak256(abi.encode("nyknyc.v2.agent", uint256 agentId))`.
 * Agent wallets don't use the main wallet's `walletIndex` series. Changing it moves every agent wallet not yet deployed.
 */
export const AGENT_SALT_DOMAIN = 'nyknyc.v2.agent';

/** One wallet per account at launch (O5 #4, N18); the index is in the salt so a second wallet can come later. */
export const LAUNCH_WALLET_INDEX = 0;

/** Gas price for users (N14, spec §9.2): actual gas + a 100 % margin, the margin capped at $0.50 per transaction. */
export const GAS_MARGIN_PERCENT = 100n;
export const GAS_MARGIN_CAP_USD_MICROS = 500_000n;
/**
 * The most paid gas balance an account can hold (O22): the app's top-up stops here; the API alerts
 * the owner above it (apps/api `credits/topup.ts`).
 */
export const PAID_BALANCE_CAP_USD_MICROS = 1_000_000_000n;

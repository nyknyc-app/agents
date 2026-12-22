// Test-only PublicClient over a fake chain: answers eth_call for WeightedValidator's views, the words validator's
// `weightedStorage` and `proposalStatus`, Kernel's words wiring (`validationConfig`, `validNonceFrom`,
// `isAllowedSelector`, `selectorConfig`), ERC-20 `balanceOf` for the `tokens` a test lists, and eth_getCode (every
// listed address has code), from a guardian list the test sets (threshold and weights included, so unsafe states can be
// simulated).
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  isAddressEqual,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import { entryPointNonceAbi, erc20Abi, weightedValidatorAbi } from '../abis.ts';
import {
  ENTRY_POINT,
  RECOVERY_ACTION,
  WEIGHTED_ECDSA_VALIDATOR,
  WEIGHTED_VALIDATOR,
} from '../addresses.ts';
import { weightedEcdsaValidatorAbi } from '../backup-words.ts';
import {
  BACKUP_WORDS_GUARDIAN_WEIGHT,
  BACKUP_WORDS_THRESHOLD,
  RECOVERY_DELAY_SECONDS,
} from '../invariants.ts';
import { encodeGuardian } from '../guardians.ts';
import { z } from 'zod';
import type { GuardianEntry } from '../guardians.ts';

export type FakeWallet = {
  readonly address: Address;
  readonly threshold: number;
  readonly entries: GuardianEntry[];
  /** The backup-words helper, the words validator's only guardian (spec §6.2); omitted = no words. */
  readonly wordsHelper?: Address;
  /** The EntryPoint's sequence for this wallet (any key; `getNonce` answers key << 64 | it); omitted = 0. */
  readonly nonce?: bigint;
  /**
   * Kernel's `validationConfig(words)` nonce is non-zero: the words validator was installed here at some point (it
   * stays after a removal, V13 M2). Omitted = whether `wordsHelper` is set.
   */
  readonly wordsEverInstalled?: boolean;
  /**
   * Kernel's wiring of the words (V13 M6: `readWordsWiring`). Omitted = exactly what the setup leaves where
   * `wordsHelper` is set (install nonce 1, `validNonceFrom` 0, `doRecovery` allowed, RecoveryAction as its fallback),
   * nothing where it isn't.
   */
  readonly wordsWiring?: {
    readonly hook?: Address;
    readonly validNonceFrom?: number;
    readonly allowed?: boolean;
    readonly fallback?: {
      readonly hook: Address;
      readonly target: Address;
      readonly callType: Hex;
    };
  };
  /**
   * The words validator's `proposalStatus` per hash (lower-case): status 0 none, 1 approved, 2 rejected, 3 executed.
   * Omitted hashes answer none.
   */
  readonly proposals?: Readonly<
    Record<Hex, { readonly status: number; readonly validAfter: number }>
  >;
};

const kernelConfigAbi = parseAbi([
  'function validationConfig(bytes21 vId) view returns ((uint32 nonce, address hook))',
  'function validNonceFrom() view returns (uint32)',
  'function isAllowedSelector(bytes21 vId, bytes4 selector) view returns (bool)',
  'function selectorConfig(bytes4 selector) view returns ((address hook, address target, bytes1 callType))',
]);
const KERNEL_VIEWS = new Set(
  [
    'validationConfig(bytes21)',
    'validNonceFrom()',
    'isAllowedSelector(bytes21,bytes4)',
    'selectorConfig(bytes4)',
  ].map((s) => toFunctionSelector(s)),
);
const ONE: Address = '0x0000000000000000000000000000000000000001';
const ONLY_ENTRYPOINT: Address = '0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF';

/** Kernel's answer to one of its views for a fake wallet (see `FakeWallet.wordsWiring`). */
function kernelView(kernel: FakeWallet, data: Hex): Hex {
  const call = decodeFunctionData({ abi: kernelConfigAbi, data });
  const words = kernel.wordsHelper !== undefined;
  const wiring = kernel.wordsWiring ?? {};
  switch (call.functionName) {
    case 'validationConfig': {
      const ever = kernel.wordsEverInstalled ?? words;
      return encodeFunctionResult({
        abi: kernelConfigAbi,
        functionName: 'validationConfig',
        result: { nonce: ever ? 1 : 0, hook: wiring.hook ?? (words ? ONE : zeroAddress) },
      });
    }
    case 'validNonceFrom':
      return encodeFunctionResult({
        abi: kernelConfigAbi,
        functionName: 'validNonceFrom',
        result: wiring.validNonceFrom ?? 0,
      });
    case 'isAllowedSelector':
      return encodeFunctionResult({
        abi: kernelConfigAbi,
        functionName: 'isAllowedSelector',
        result: wiring.allowed ?? words,
      });
    case 'selectorConfig':
      return encodeFunctionResult({
        abi: kernelConfigAbi,
        functionName: 'selectorConfig',
        result:
          wiring.fallback ??
          (words
            ? { hook: ONLY_ENTRYPOINT, target: RECOVERY_ACTION, callType: '0xff' }
            : { hook: zeroAddress, target: zeroAddress, callType: '0x00' }),
      });
  }
}

const address_ = z.custom<Address>((v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v));
const hex_ = z.custom<Hex>((v) => typeof v === 'string' && /^0x[0-9a-fA-F]*$/.test(v));

function guardianType(entry: GuardianEntry): Hex {
  return entry.guardian.type === 'passkey' ? '0x02' : '0x01';
}

/**
 * `timestamp`: what the latest block answers (unix seconds; the app's recovery screens read the chain's clock).
 * `contracts`: other addresses with code (and an ERC-1967 implementation slot), e.g. a Send recipient.
 */
export function fakeChain(
  wallets: readonly FakeWallet[],
  options: {
    readonly timestamp?: number;
    readonly contracts?: readonly {
      readonly address: Address;
      readonly code: Hex;
      readonly implementationSlot?: Hex;
    }[];
    /** ERC-20 balances: `balanceOf(owner)` on `token` answers `amount` (0 for other owners). */
    readonly tokens?: readonly {
      readonly token: Address;
      readonly owner: Address;
      readonly amount: bigint;
    }[];
    /** Native balances (`eth_getBalance`); other addresses answer 0. */
    readonly coins?: readonly { readonly owner: Address; readonly amount: bigint }[];
    /** Transaction receipts (`eth_getTransactionReceipt`, logs only); other hashes answer "not found". */
    readonly receipts?: readonly {
      readonly transactionHash: Hex;
      readonly logs: readonly {
        readonly address: Address;
        readonly topics: readonly Hex[];
        readonly data: Hex;
      }[];
    }[];
  } = {},
): PublicClient {
  const contract = (address: Address) =>
    options.contracts?.find((c) => isAddressEqual(c.address, address));
  const find = (address: Address) => wallets.find((w) => isAddressEqual(w.address, address));
  return createPublicClient({
    transport: custom({
      request({ method, params }: { method: string; params: unknown }) {
        if (method === 'eth_chainId') return Promise.resolve('0x1');
        if (method === 'eth_blockNumber') return Promise.resolve('0x1');
        if (method === 'eth_getBlockByNumber')
          return Promise.resolve({
            number: '0x1',
            hash: `0x${'00'.repeat(32)}`,
            parentHash: `0x${'00'.repeat(32)}`,
            timestamp: `0x${(options.timestamp ?? 0).toString(16)}`,
            transactions: [],
          });
        if (method === 'eth_getCode') {
          const [address] = z.tuple([address_]).rest(z.unknown()).parse(params);
          const other = contract(address);
          if (other !== undefined) return Promise.resolve(other.code);
          return Promise.resolve(find(address) === undefined ? '0x' : '0x60806040');
        }
        if (method === 'eth_getBalance') {
          const [owner] = z.tuple([address_]).rest(z.unknown()).parse(params);
          const amount = options.coins?.find((c) => isAddressEqual(c.owner, owner))?.amount ?? 0n;
          return Promise.resolve(`0x${amount.toString(16)}`);
        }
        if (method === 'eth_getTransactionReceipt') {
          const [hash] = z.tuple([hex_]).rest(z.unknown()).parse(params);
          const receipt = options.receipts?.find(
            (r) => r.transactionHash.toLowerCase() === hash.toLowerCase(),
          );
          if (receipt === undefined) return Promise.resolve(null);
          const block = `0x${'11'.repeat(32)}`;
          return Promise.resolve({
            transactionHash: receipt.transactionHash,
            transactionIndex: '0x0',
            blockHash: block,
            blockNumber: '0x1',
            from: ENTRY_POINT,
            to: ENTRY_POINT,
            cumulativeGasUsed: '0x1',
            gasUsed: '0x1',
            effectiveGasPrice: '0x1',
            contractAddress: null,
            logsBloom: `0x${'00'.repeat(256)}`,
            status: '0x1',
            type: '0x2',
            logs: receipt.logs.map((log, i) => ({
              ...log,
              topics: [...log.topics],
              blockHash: block,
              blockNumber: '0x1',
              transactionHash: receipt.transactionHash,
              transactionIndex: '0x0',
              logIndex: `0x${i.toString(16)}`,
              removed: false,
            })),
          });
        }
        if (method === 'eth_getStorageAt') {
          // Only the `contracts` answer a slot (any slot: the tests read only ERC-1967's); everything else is empty.
          const [address] = z.tuple([address_]).rest(z.unknown()).parse(params);
          return Promise.resolve(contract(address)?.implementationSlot ?? `0x${'00'.repeat(32)}`);
        }
        if (method === 'eth_call') {
          const [{ to, data }] = z
            .tuple([z.object({ to: address_, data: hex_ })])
            .rest(z.unknown())
            .parse(params);
          if (options.tokens?.some((t) => isAddressEqual(t.token, to)) === true) {
            const call = decodeFunctionData({ abi: erc20Abi, data });
            if (call.functionName !== 'balanceOf') throw new Error('unexpected token call');
            const [owner] = call.args;
            const row = options.tokens.find(
              (t) => isAddressEqual(t.token, to) && isAddressEqual(t.owner, owner),
            );
            return Promise.resolve(
              encodeFunctionResult({
                abi: erc20Abi,
                functionName: 'balanceOf',
                result: row?.amount ?? 0n,
              }),
            );
          }
          if (isAddressEqual(to, ENTRY_POINT)) {
            const call = decodeFunctionData({ abi: entryPointNonceAbi, data });
            return Promise.resolve(
              encodeFunctionResult({
                abi: entryPointNonceAbi,
                functionName: 'getNonce',
                // Like the EntryPoint: the key in the top 192 bits, the sequence below.
                result: (call.args[1] << 64n) | (find(call.args[0])?.nonce ?? 0n),
              }),
            );
          }
          if (isAddressEqual(to, WEIGHTED_ECDSA_VALIDATOR)) {
            const call = decodeFunctionData({ abi: weightedEcdsaValidatorAbi, data });
            if (call.functionName === 'proposalStatus') {
              const p = find(call.args[1])?.proposals?.[call.args[0].toLowerCase() as Hex];
              return Promise.resolve(
                encodeFunctionResult({
                  abi: weightedEcdsaValidatorAbi,
                  functionName: 'proposalStatus',
                  result: [p?.status ?? 0, p?.validAfter ?? 0],
                }),
              );
            }
            if (call.functionName !== 'weightedStorage') throw new Error('unexpected words call');
            const helper = find(call.args[0])?.wordsHelper;
            return Promise.resolve(
              encodeFunctionResult({
                abi: weightedEcdsaValidatorAbi,
                functionName: 'weightedStorage',
                result:
                  helper === undefined
                    ? [0, 0, 0, zeroAddress]
                    : [
                        BACKUP_WORDS_GUARDIAN_WEIGHT,
                        BACKUP_WORDS_THRESHOLD,
                        RECOVERY_DELAY_SECONDS,
                        helper,
                      ],
              }),
            );
          }
          const kernel = find(to);
          if (kernel !== undefined && KERNEL_VIEWS.has(data.slice(0, 10) as Hex))
            return Promise.resolve(kernelView(kernel, data));
          if (!isAddressEqual(to, WEIGHTED_VALIDATOR)) throw new Error('unexpected eth_call');
          const call = decodeFunctionData({ abi: weightedValidatorAbi, data });
          if (call.functionName === 'weightedStorage') {
            const w = find(call.args[0]);
            const total = w?.entries.reduce((sum, e) => sum + e.weight, 0) ?? 0;
            return Promise.resolve(
              encodeFunctionResult({
                abi: weightedValidatorAbi,
                functionName: 'weightedStorage',
                result: [total, w?.threshold ?? 0, w?.entries.length ?? 0],
              }),
            );
          }
          if (call.functionName === 'guardian') {
            const entry = find(call.args[1])?.entries[Number(call.args[0])];
            if (entry === undefined) throw new Error('InvalidIndex');
            const encoded = encodeGuardian(entry);
            return Promise.resolve(
              encodeFunctionResult({
                abi: weightedValidatorAbi,
                functionName: 'guardian',
                result: [guardianType(entry), entry.weight, `0x${encoded.slice(10)}`],
              }),
            );
          }
        }
        throw new Error(`fake chain: ${method} not handled`);
      },
    }),
  });
}

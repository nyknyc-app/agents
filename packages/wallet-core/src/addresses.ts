// Deployed contracts every NYKNYC v2 wallet uses (spec §1). Same address on every launch chain and testnet, checked
// on-chain in docs/spec/onchain-check.md and by the V4 fork tests. `addresses.test.ts` keeps them equal to the fork
// tests' `contracts/test/fork/lib/Addresses.sol` and to the ZeroDev SDK's Kernel 3.3 entry.
import { constants } from '@zerodev/sdk';
import type { Address, Hex } from 'viem';
import { entryPoint07Address } from 'viem/account-abstraction';

const kernel33 = constants.KernelVersionToAddressesMap['0.3.3'];

function fromSdk<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`@zerodev/sdk has no Kernel 0.3.3 ${name}`);
  return value;
}

/** ERC-4337 EntryPoint v0.7. */
export const ENTRY_POINT: Address = entryPoint07Address;

/** Kernel v3.3 implementation (`accountId()` = "kernel.advanced.v0.3.3"). */
export const KERNEL_IMPLEMENTATION: Address = kernel33.accountImplementationAddress;

/** KernelFactory v3.3: deploys the wallet as an ERC-1967 proxy at `CREATE2(keccak256(initData ‖ salt))`. */
export const KERNEL_FACTORY: Address = kernel33.factoryAddress;

/** FactoryStaker (ZeroDev's staked meta factory): the userOp `factory`; it calls KernelFactory. */
export const FACTORY_STAKER: Address = fromSdk(kernel33.metaFactoryAddress, 'metaFactoryAddress');

/** keccak256 of the ERC-1967 proxy init code KernelFactory deploys for Kernel 3.3 (offline address prediction). */
export const KERNEL_PROXY_INIT_CODE_HASH: Hex = fromSdk(kernel33.initCodeHash, 'initCodeHash');

/** WeightedValidator r1-k1 0.0.2: the root validator of every v1 and v2 wallet (spec §1.2). */
export const WEIGHTED_VALIDATOR: Address = '0x144F02c15a8CB2E01D35bf2af8e9eFD96401e44b';

/** ZeroDev ECDSA validator (Kernel ≥ 0.3.1): the root of the backup-words helper account (spec §6.2). */
export const ECDSA_VALIDATOR: Address = '0x845ADb2C711129d4f3966735eD98a9F09fC4cE57';

/** ZeroDev WeightedECDSAValidator for Kernel 0.3.0–0.3.3: the backup-words validator (spec §6.1, N19). */
export const WEIGHTED_ECDSA_VALIDATOR: Address = '0xeD89244160CfE273800B58b1B534031699dFeEEE';

/** ZeroDev RecoveryAction (EntryPoint 0.7): `doRecovery(validator, data)`, the wallet's fallback for recovery. */
export const RECOVERY_ACTION: Address = '0xe884C2868CC82c16177eC73a93f7D9E6F3A5DC6E';

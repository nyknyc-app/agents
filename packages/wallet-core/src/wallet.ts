// Creating a wallet (spec §1.1): Kernel 3.3 with WeightedValidator as root, guarded by the first passkey, deployed by
// the wallet's first userOp through FactoryStaker. The address is the same on every chain (same init data + salt).
import { concat, encodeFunctionData, getContractAddress, keccak256, zeroAddress } from 'viem';
import type { Address, Hex } from 'viem';
import { KernelFactoryStakerAbi, KernelV3_3AccountAbi } from './abis.ts';
import {
  FACTORY_STAKER,
  KERNEL_FACTORY,
  KERNEL_PROXY_INIT_CODE_HASH,
  WEIGHTED_VALIDATOR,
} from './addresses.ts';
import type { Guardian } from './guardians.ts';
import { walletSalt } from './salt.ts';
import { encodeValidatorData } from './validator-data.ts';

/** Kernel ValidationId of a plain validator: type 0x01 ‖ validator address (21 B). */
export const ROOT_VALIDATION_ID: Hex = concat(['0x01', WEIGHTED_VALIDATOR]);

/** Everything needed to show the address and to deploy the wallet with its first userOp on any chain. */
export type WalletDeployment = {
  readonly address: Address;
  readonly salt: Hex;
  /** The ORIGINAL guardians (A1): later deploys on new chains must use them, never today's list. */
  readonly initialGuardians: readonly Guardian[];
  /** userOp `factory` and `factoryData` (v0.7 split of `initCode`). */
  readonly factory: Address;
  readonly factoryData: Hex;
};

/** Kernel `initialize`: root = WeightedValidator, no hook, no hook data, no init config (spec §1.1). */
export function kernelInitializeCall(guardians: readonly Guardian[]): Hex {
  return encodeFunctionData({
    abi: KernelV3_3AccountAbi,
    functionName: 'initialize',
    args: [ROOT_VALIDATION_ID, zeroAddress, encodeValidatorData(guardians), '0x', []],
  });
}

/** `FactoryStaker.deployWithFactory(KernelFactory, initialize call, salt)`. */
export function factoryData(guardians: readonly Guardian[], salt: Hex): Hex {
  return encodeFunctionData({
    abi: KernelFactoryStakerAbi,
    functionName: 'deployWithFactory',
    args: [KERNEL_FACTORY, kernelInitializeCall(guardians), salt],
  });
}

/**
 * Counterfactual address, computed offline the way KernelFactory does (`keccak256(initData ‖ salt)` as the CREATE2
 * salt of an ERC-1967 proxy). Tested against the factory's own answer from the fork tests.
 */
export function walletAddress(guardians: readonly Guardian[], salt: Hex): Address {
  return getContractAddress({
    opcode: 'CREATE2',
    from: KERNEL_FACTORY,
    salt: keccak256(concat([kernelInitializeCall(guardians), salt])),
    bytecodeHash: KERNEL_PROXY_INIT_CODE_HASH,
  });
}

/** A new wallet for an account, guarded by its first passkey. */
export function createWallet(args: {
  readonly accountId: bigint;
  readonly walletIndex: number;
  readonly firstPasskey: Guardian;
}): WalletDeployment {
  const salt = walletSalt(args.accountId, args.walletIndex);
  const initialGuardians = [args.firstPasskey];
  return {
    address: walletAddress(initialGuardians, salt),
    salt,
    initialGuardians,
    factory: FACTORY_STAKER,
    factoryData: factoryData(initialGuardians, salt),
  };
}

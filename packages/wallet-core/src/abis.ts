// ABIs wallet-core encodes and decodes with. Kernel and the factory come from the ZeroDev SDK; ERC-20 from viem.
// WeightedValidator's is written here from its verified source (Sourcify full match, spec §1.2): the
// @zerodev/weighted-validator package doesn't export its ABI (see CLAUDE.md "Why not the weighted-validator plugin").
import { parseAbi } from 'viem';

export { KernelFactoryStakerAbi, KernelV3FactoryAbi, KernelV3_3AccountAbi } from '@zerodev/sdk';
export { erc20Abi } from 'viem';

export const weightedValidatorAbi = parseAbi([
  // data = threshold (3 B) ‖ delay (6 B, unused) ‖ abi.encode(bytes[] guardians); replaces msg.sender's whole list.
  'function renew(bytes data)',
  'function isInitialized(address account) view returns (bool)',
  'function weightedStorage(address account) view returns (uint24 totalWeight, uint24 threshold, uint32 guardianLength)',
  'function guardian(uint256 index, address account) view returns (bytes1 guardianType, uint24 weight, bytes encodedPublicKey)',
]);

/** EntryPoint v0.7 nonce reader (key 0 = Kernel's root validator, default mode). */
export const entryPointNonceAbi = parseAbi([
  'function getNonce(address sender, uint192 key) view returns (uint256 nonce)',
]);

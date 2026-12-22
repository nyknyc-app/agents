// Kernel `execute` calldata (ERC-7579 modes as Kernel 3.3 decodes them), both ways. Building: one call = single
// mode, several = batch. Decoding is what the popup uses to check a userOp's callData against what it showed (T1).
import {
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  hexToBigInt,
  size,
  slice,
} from 'viem';
import type { Address, Hex } from 'viem';
import { KernelV3_3AccountAbi } from './abis.ts';

export type Call = { readonly to: Address; readonly value: bigint; readonly data: Hex };

/** Byte 0 = call type (0x00 single, 0x01 batch), byte 1 = exec type (0x00 revert on failure), rest zero. */
export const MODE_SINGLE: Hex = `0x${'00'.repeat(32)}`;
export const MODE_BATCH: Hex = `0x01${'00'.repeat(31)}`;

const executionsParams = [
  {
    type: 'tuple[]',
    components: [
      { name: 'target', type: 'address' },
      { name: 'value', type: 'uint256' },
      { name: 'callData', type: 'bytes' },
    ],
  },
] as const;

export function encodeExecute(calls: readonly Call[]): Hex {
  const [first, ...rest] = calls;
  if (first === undefined) throw new Error('no calls to execute');
  if (rest.length === 0) {
    return encodeFunctionData({
      abi: KernelV3_3AccountAbi,
      functionName: 'execute',
      args: [
        MODE_SINGLE,
        encodePacked(['address', 'uint256', 'bytes'], [first.to, first.value, first.data]),
      ],
    });
  }
  return encodeFunctionData({
    abi: KernelV3_3AccountAbi,
    functionName: 'execute',
    args: [
      MODE_BATCH,
      encodeAbiParameters(executionsParams, [
        calls.map((c) => ({ target: c.to, value: c.value, callData: c.data })),
      ]),
    ],
  });
}

/**
 * The calls inside a userOp's `callData`. Accepts only `execute` in single or batch mode with revert-on-failure, and
 * only canonical bytes (re-encoding must give the input back); anything else throws, and the popup refuses to sign.
 */
export function decodeExecute(callData: Hex): Call[] {
  const decoded = decodeFunctionData({ abi: KernelV3_3AccountAbi, data: callData });
  if (decoded.functionName !== 'execute')
    throw new Error(`userOp calls ${decoded.functionName}, not execute`);
  const [mode, executionCalldata] = decoded.args;
  let calls: Call[];
  if (mode.toLowerCase() === MODE_SINGLE) {
    if (size(executionCalldata) < 52) throw new Error('single execution too short');
    calls = [
      {
        to: getAddress(slice(executionCalldata, 0, 20)),
        value: hexToBigInt(slice(executionCalldata, 20, 52)),
        data: size(executionCalldata) === 52 ? '0x' : slice(executionCalldata, 52),
      },
    ];
  } else if (mode.toLowerCase() === MODE_BATCH) {
    const [executions] = decodeAbiParameters(executionsParams, executionCalldata);
    calls = executions.map((e) => ({ to: e.target, value: e.value, data: e.callData }));
  } else {
    throw new Error(`unsupported execution mode ${mode}`);
  }
  if (encodeExecute(calls).toLowerCase() !== callData.toLowerCase())
    throw new Error('callData is not in canonical form');
  return calls;
}

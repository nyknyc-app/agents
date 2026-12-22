import { encodeFunctionData, erc20Abi, parseAbi } from 'viem';
import type { Address, Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { agentRecipientRefusal, callMoney } from './agent-recipients.ts';
import type { Call } from './calls.ts';
import { PERMIT2 } from './decode-message.ts';

const TOKEN: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const FRIEND: Address = '0x00000000000000000000000000000000000f1e4d';
const THIEF: Address = '0x00000000000000000000000000000000000bad00';
const NFT_ABI = parseAbi([
  'function setApprovalForAll(address operator, bool approved)',
  'function safeTransferFrom(address from, address to, uint256 id)',
  'function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)',
  'function increaseAllowance(address spender, uint256 amount)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
]);
const call = (data: Hex, to: Address = TOKEN): Call => ({ to, value: 0n, data });
const transfer = (to: Address) =>
  call(encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [to, 1n] }));
const approve = (spender: Address, amount: bigint) =>
  call(encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }));
const listed = { allowed: [TOKEN, FRIEND], allowPermit: false };
const noList = { allowed: [], allowPermit: false };

describe('agentRecipientRefusal (AG9 S2)', () => {
  it('with a list, the token being listed is not enough: the recipient must be listed too', () => {
    expect(agentRecipientRefusal([transfer(FRIEND)], listed)).toBeNull();
    expect(agentRecipientRefusal([transfer(THIEF)], listed)).toMatch(/pays 0x0+BAd00/);
    const from = call(
      encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transferFrom',
        args: [FRIEND, THIEF, 1n],
      }),
    );
    expect(agentRecipientRefusal([from], listed)).toMatch(/pays/);
    for (const data of [
      encodeFunctionData({
        abi: NFT_ABI,
        functionName: 'safeTransferFrom',
        args: [FRIEND, THIEF, 1n],
      }),
      encodeFunctionData({
        abi: NFT_ABI,
        functionName: 'safeTransferFrom',
        args: [FRIEND, THIEF, 1n, 2n, '0x'],
      }),
    ])
      expect(agentRecipientRefusal([call(data)], listed)).toMatch(/pays/);
    // The target itself, ETH to a stranger, a second call.
    expect(agentRecipientRefusal([{ to: THIEF, value: 1n, data: '0x' }], listed)).toMatch(
      /not in this agent's allowed recipients/,
    );
    expect(agentRecipientRefusal([transfer(FRIEND), transfer(THIEF)], listed)).not.toBeNull();
  });

  it('approvals: listed spender fine; unlisted refused with a list, needs allowPermit without one', () => {
    expect(agentRecipientRefusal([approve(FRIEND, 5n)], listed)).toBeNull();
    expect(agentRecipientRefusal([approve(THIEF, 5n)], listed)).toMatch(/take the wallet's tokens/);
    expect(agentRecipientRefusal([approve(THIEF, 5n)], { ...listed, allowPermit: true })).toMatch(
      /allowed recipients/,
    );
    expect(agentRecipientRefusal([approve(THIEF, 5n)], noList)).toMatch(/allowPermit/);
    expect(
      agentRecipientRefusal([approve(THIEF, 5n)], { ...noList, allowPermit: true }),
    ).toBeNull();
    // Taking an approval back is always fine.
    expect(agentRecipientRefusal([approve(THIEF, 0n)], noList)).toBeNull();
    expect(agentRecipientRefusal([approve(THIEF, 0n)], listed)).toBeNull();
    const all = (on: boolean) =>
      call(
        encodeFunctionData({ abi: NFT_ABI, functionName: 'setApprovalForAll', args: [THIEF, on] }),
      );
    expect(agentRecipientRefusal([all(true)], noList)).toMatch(/allowPermit/);
    expect(agentRecipientRefusal([all(false)], noList)).toBeNull();
    const more = call(
      encodeFunctionData({ abi: NFT_ABI, functionName: 'increaseAllowance', args: [THIEF, 1n] }),
    );
    expect(agentRecipientRefusal([more], noList)).toMatch(/allowPermit/);
    const permit2 = encodeFunctionData({
      abi: NFT_ABI,
      functionName: 'approve',
      args: [TOKEN, THIEF, 1n, 0],
    });
    expect(agentRecipientRefusal([call(permit2, PERMIT2)], noList)).toMatch(/allowPermit/);
    // The same 4-argument selector elsewhere is an unknown function, judged by its target only.
    expect(callMoney(call(permit2, TOKEN))).toEqual({ kind: 'other' });
  });

  it('refuses a known selector whose data does not decode; unknown functions pass by target', () => {
    expect(agentRecipientRefusal([call('0xa9059cbb1234')], noList)).toMatch(/doesn't decode/);
    expect(agentRecipientRefusal([call('0x12345678')], noList)).toBeNull();
    expect(agentRecipientRefusal([{ to: THIEF, value: 1n, data: '0x' }], noList)).toBeNull();
  });
});

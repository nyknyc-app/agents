import { encodeFunctionData, getAddress } from 'viem';
import type { Address, Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { KernelV3_3AccountAbi, erc20Abi } from './abis.ts';
import { ENTRY_POINT, WEIGHTED_VALIDATOR } from './addresses.ts';
import {
  agentCallDataRefusal,
  agentCallRefusal,
  createAgentWallet,
  ownerAgentCallDataCheck,
  ownerAgentCallsCheck,
} from './agent-wallet.ts';
import { renewCall } from './approvers.ts';
import { encodeExecute } from './calls.ts';
import { chainById } from './chains.ts';
import { ecdsaGuardian } from './guardians.ts';
import { agentWalletSalt } from './salt.ts';
import { makePasskey } from './test-support/passkey.ts';
import { UnsafeGuardianSetError } from './validator-data.ts';
import { walletAddress } from './wallet.ts';

const AGENT: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const AGENT_ID = 0x0000000000004000800000000000000an;
const phone = makePasskey('phone').guardian;
const laptop = makePasskey('laptop').guardian;
const wallet = createAgentWallet({
  agentId: AGENT_ID,
  agentSigner: AGENT,
  ownerGuardians: [phone, laptop],
});
const ctx = { wallet: wallet.address, chain: chainById(11155111) };
const usdc = chainById(11155111).stablecoins[0]?.address;
const recipient = getAddress('0x00000000000000000000000000000000000b0b0b');

describe('agent wallets (spec §14.3)', () => {
  it('list the agent key first, then the owner keys in order, at the agent salt', () => {
    expect(wallet.initialGuardians).toEqual([ecdsaGuardian(AGENT), phone, laptop]);
    expect(wallet.salt).toBe(agentWalletSalt(AGENT_ID));
    expect(wallet.address).toBe(walletAddress([ecdsaGuardian(AGENT), phone, laptop], wallet.salt));
  });

  it('change address with every signer, so the SDK can check the owner half by computing it', () => {
    const other = createAgentWallet({
      agentId: AGENT_ID,
      agentSigner: AGENT,
      ownerGuardians: [phone],
    });
    expect(other.address).not.toBe(wallet.address);
    const reordered = createAgentWallet({
      agentId: AGENT_ID,
      agentSigner: AGENT,
      ownerGuardians: [laptop, phone],
    });
    expect(reordered.address).not.toBe(wallet.address);
  });

  it('refuse no owner keys, the agent key among the owner keys, and more than 10 keys (E2)', () => {
    expect(() =>
      createAgentWallet({ agentId: AGENT_ID, agentSigner: AGENT, ownerGuardians: [] }),
    ).toThrow(/owner/);
    expect(() =>
      createAgentWallet({
        agentId: AGENT_ID,
        agentSigner: AGENT,
        ownerGuardians: [ecdsaGuardian(AGENT)],
      }),
    ).toThrow(UnsafeGuardianSetError);
    const ten = Array.from({ length: 10 }, (_, i) => makePasskey(`k${String(i)}`).guardian);
    expect(() =>
      createAgentWallet({ agentId: AGENT_ID, agentSigner: AGENT, ownerGuardians: ten }),
    ).toThrow(/too-many-guardians/);
  });
});

describe('agentCallRefusal (spec §14.3: a tricked agent)', () => {
  const transfer = {
    to: usdc ?? recipient,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient, 1n] }),
  };
  const send = { to: recipient, value: 1n, data: '0x' as Hex };

  it('lets plain sends, token transfers and unknown contract calls through', () => {
    expect(agentCallRefusal([send, transfer], ctx)).toBeNull();
    expect(agentCallRefusal([{ to: recipient, value: 0n, data: '0x12345678' }], ctx)).toBeNull();
    expect(agentCallDataRefusal(encodeExecute([send, transfer]), ctx)).toBeNull();
  });

  it('refuses a renew of the wallet keys, alone or hidden after a send', () => {
    const renew = renewCall([ecdsaGuardian(AGENT)]);
    expect(renew.to).toBe(WEIGHTED_VALIDATOR);
    expect(agentCallRefusal([renew], ctx)).toMatch(/never changes/);
    expect(agentCallRefusal([send, renew], ctx)).toMatch(/never changes/);
    expect(agentCallDataRefusal(encodeExecute([send, renew]), ctx)).toMatch(/never changes/);
  });

  it('refuses calls to the wallet itself, the EntryPoint, and an empty list', () => {
    const upgrade = {
      to: wallet.address,
      value: 0n,
      data: encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'upgradeTo',
        args: [recipient],
      }),
    };
    expect(agentCallRefusal([upgrade], ctx)).toMatch(/changes the wallet itself/);
    expect(agentCallRefusal([{ to: ENTRY_POINT, value: 0n, data: '0x' }], ctx)).toMatch(
      /EntryPoint/,
    );
    expect(agentCallRefusal([], ctx)).toBe('no calls');
  });

  it('refuses callData that is not a plain execute (delegatecall mode, other functions, extra bytes)', () => {
    const delegate = encodeFunctionData({
      abi: KernelV3_3AccountAbi,
      functionName: 'execute',
      args: [`0xff${'00'.repeat(31)}`, `${recipient}${'00'.repeat(32)}`],
    });
    expect(agentCallDataRefusal(delegate, ctx)).toBe('not a plain Kernel execute call');
    expect(agentCallDataRefusal(`${encodeExecute([send])}00`, ctx)).toBe(
      'not a plain Kernel execute call',
    );
  });
});

describe("the owner's actions on an agent wallet (spec §14.3, AG7 parts 2–3)", () => {
  const owner = getAddress('0x00000000000000000000000000000000000a11ce');
  const ipad = makePasskey('ipad').guardian;
  const stranger = makePasskey('stranger').guardian;
  // The account's recorded keys (phone, laptop, and the iPad added after the agent was made).
  const facts = {
    agentSigner: AGENT,
    ownerWallet: owner,
    original: wallet.initialGuardians,
    ownerKeys: [phone, laptop, ipad],
  };
  const coin = { to: owner, value: 5n, data: '0x' as Hex };
  const usdcBack = {
    to: usdc ?? recipient,
    value: 0n,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [owner, 7n] }),
  };

  it('takes the coin and tokens back to the owner main wallet only', () => {
    expect(ownerAgentCallsCheck([coin, usdcBack], ctx, facts)).toEqual({
      ok: true,
      action: 'take-back',
    });
    expect(ownerAgentCallsCheck([usdcBack], ctx, facts)).toEqual({ ok: true, action: 'take-back' });
    const elsewhere = { ...coin, to: recipient };
    expect(ownerAgentCallsCheck([elsewhere], ctx, facts)).toMatchObject({ ok: false });
    const tokenElsewhere = {
      ...usdcBack,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient, 7n] }),
    };
    expect(ownerAgentCallsCheck([coin, tokenElsewhere], ctx, facts)).toMatchObject({ ok: false });
  });

  it('refuses an approve, a zero amount, a token twice and an empty list', () => {
    const approve = {
      ...usdcBack,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [owner, 7n] }),
    };
    expect(ownerAgentCallsCheck([approve], ctx, facts)).toMatchObject({ ok: false });
    expect(ownerAgentCallsCheck([{ ...coin, value: 0n }], ctx, facts)).toMatchObject({ ok: false });
    expect(ownerAgentCallsCheck([usdcBack, usdcBack], ctx, facts)).toMatchObject({ ok: false });
    expect(ownerAgentCallsCheck([coin, coin], ctx, facts)).toMatchObject({ ok: false });
    expect(ownerAgentCallsCheck([], ctx, facts)).toEqual({ ok: false, reason: 'no calls' });
  });

  it("removes the agent's key: one renew to a list without it", () => {
    expect(ownerAgentCallsCheck([renewCall([phone, laptop])], ctx, facts)).toEqual({
      ok: true,
      action: 'remove-key',
    });
    expect(
      ownerAgentCallsCheck([renewCall([ecdsaGuardian(AGENT), phone])], ctx, facts),
    ).toMatchObject({ ok: false });
    // AG9 A3: the list left must be the wallet's own keys or the owner's (never a stranger slipped in).
    expect(ownerAgentCallsCheck([renewCall([phone, laptop, ipad])], ctx, facts)).toEqual({
      ok: true,
      action: 'remove-key',
    });
    expect(ownerAgentCallsCheck([renewCall([phone, stranger])], ctx, facts)).toMatchObject({
      ok: false,
    });
    expect(ownerAgentCallsCheck([renewCall([stranger])], ctx, facts)).toMatchObject({ ok: false });
    // Never mixed with anything else in one op.
    expect(ownerAgentCallsCheck([renewCall([phone]), coin], ctx, facts)).toMatchObject({
      ok: false,
    });
    expect(
      ownerAgentCallsCheck([renewCall([phone]), renewCall([laptop])], ctx, facts),
    ).toMatchObject({ ok: false });
  });

  it("adds the owner's newer keys: one renew = the original list + owner keys after it", () => {
    const agentKey = ecdsaGuardian(AGENT);
    const watch = makePasskey('watch').guardian;
    expect(
      ownerAgentCallsCheck([renewCall([agentKey, phone, laptop, ipad, watch])], ctx, {
        ...facts,
        ownerKeys: [phone, laptop, ipad, watch],
      }),
    ).toEqual({ ok: true, action: 'add-key' });
    // Nothing added, a key of the original list dropped or moved: refused (only appending).
    expect(ownerAgentCallsCheck([renewCall([agentKey, phone, laptop])], ctx, facts)).toMatchObject({
      ok: false,
    });
    expect(ownerAgentCallsCheck([renewCall([agentKey, phone, ipad])], ctx, facts)).toMatchObject({
      ok: false,
    });
    expect(
      ownerAgentCallsCheck([renewCall([agentKey, laptop, phone, ipad])], ctx, facts),
    ).toMatchObject({ ok: false });
    expect(ownerAgentCallsCheck([renewCall([agentKey, phone, laptop, ipad])], ctx, facts)).toEqual({
      ok: true,
      action: 'add-key',
    });
    // A stranger's key never rides along, even next to the owner's.
    expect(
      ownerAgentCallsCheck([renewCall([agentKey, phone, laptop, stranger])], ctx, facts),
    ).toMatchObject({ ok: false });
    // Without the facts' owner keys (an API that recorded none), nothing is added.
    expect(
      ownerAgentCallsCheck([renewCall([agentKey, phone, laptop, ipad])], ctx, {
        ...facts,
        ownerKeys: [],
      }),
    ).toMatchObject({ ok: false });
    // The agent's key alone: the owner would lock themselves out.
    expect(ownerAgentCallsCheck([renewCall([agentKey])], ctx, facts)).toMatchObject({ ok: false });
    // Never mixed with a transfer.
    expect(
      ownerAgentCallsCheck([renewCall([agentKey, phone, laptop, ipad]), coin], ctx, facts),
    ).toMatchObject({ ok: false });
    expect(
      ownerAgentCallDataCheck(
        encodeExecute([renewCall([agentKey, phone, laptop, ipad])]),
        ctx,
        facts,
      ),
    ).toEqual({ ok: true, action: 'add-key' });
  });

  it('refuses everything else: wallet admin, unknown calls, the EntryPoint', () => {
    const upgrade = {
      to: wallet.address,
      value: 0n,
      data: encodeFunctionData({
        abi: KernelV3_3AccountAbi,
        functionName: 'upgradeTo',
        args: [recipient],
      }),
    };
    expect(ownerAgentCallsCheck([upgrade], ctx, facts)).toMatchObject({ ok: false });
    expect(
      ownerAgentCallsCheck([{ to: owner, value: 1n, data: '0xdeadbeef' }], ctx, facts),
    ).toMatchObject({ ok: false });
    expect(
      ownerAgentCallsCheck([{ to: ENTRY_POINT, value: 1n, data: '0x' }], ctx, facts),
    ).toMatchObject({ ok: false });
  });

  it('reads callData only as a plain execute', () => {
    expect(ownerAgentCallDataCheck(encodeExecute([coin]), ctx, facts)).toEqual({
      ok: true,
      action: 'take-back',
    });
    expect(ownerAgentCallDataCheck(`${encodeExecute([coin])}00`, ctx, facts)).toMatchObject({
      ok: false,
    });
  });
});

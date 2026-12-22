// The SDK against a fake NYKNYC API (in memory, through `fetch`) and wallet-core's fake chain: registration with the
// key's proof, the owner check against a lying API, the op flow (T1: hash computed here, a quote for another op
// refused), E1 by name, the agent's refusals before anything is quoted, messages and permits. The real API and the
// real contracts: `just agent-e2e` (apps/api scripts/agent-sdk-e2e.ts).
import {
  LAUNCH_WALLET_INDEX,
  accountIdToUint,
  applyGasQuote,
  createAgentWallet,
  createWallet as createOwnerWallet,
  ecdsaGuardian,
  guardianKey,
  partnerMessageChallenge,
  renewCall,
  userOpHash,
  verifySignerRegistration,
  walletSalt,
} from '@nyknyc/wallet-core';
import type { Guardian, UserOp } from '@nyknyc/wallet-core';
import { fakeChain, makePasskey, userOperationEventLog } from '@nyknyc/wallet-core/test-support';
import type { FakeWallet } from '@nyknyc/wallet-core/test-support';
import { inspect } from 'node:util';
import type { Address, Hex } from 'viem';
import {
  decodeAbiParameters,
  getAddress,
  hashMessage,
  isAddressEqual,
  numberToHex,
  parseAbi,
  recoverAddress,
  slice,
} from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openWallet } from './agent.ts';
import type { AgentOptions } from './agent.ts';
import type { Fetch } from './api.ts';

const SEPOLIA = 11_155_111;
const API_KEY = `nyk_test_${'A'.repeat(43)}`;
const OWNER_ACCOUNT = '3f1c2a4e-1b2c-4d5e-8f90-123456789abc';
const AGENT_ID = '7a9e0c1d-2b3c-4d5e-9f01-23456789abcd';
const RECIPIENT = getAddress('0x00000000000000000000000000000000000000Aa');

const phone = makePasskey('agent-sdk.owner-phone');
const ownerWallet = createOwnerWallet({
  accountId: accountIdToUint(OWNER_ACCOUNT),
  walletIndex: LAUNCH_WALLET_INDEX,
  firstPasskey: phone.guardian,
}).address;

function keyJson(guardian: Guardian) {
  return guardian.type === 'ecdsa'
    ? { type: 'ecdsa', address: guardian.address }
    : {
        type: 'passkey',
        x: numberToHex(guardian.x, { size: 32 }),
        y: numberToHex(guardian.y, { size: 32 }),
        authenticatorIdHash: guardian.authenticatorIdHash,
        key: guardianKey(guardian),
      };
}

const quoteFields = {
  callGasLimit: '0x30d40',
  verificationGasLimit: '0x30d40',
  preVerificationGas: '0xc350',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x3b9aca00',
  paymaster: '0x777777777777AeC03fd955926DbF81597e66834C',
  paymasterData: '0x1234',
  paymasterVerificationGasLimit: '0x186a0',
  paymasterPostOpGasLimit: '0xc350',
};

const unsignedOp = z.object({
  sender: z.string(),
  nonce: z.string(),
  callData: z.string(),
  factory: z.string().optional(),
  factoryData: z.string().optional(),
});
const hex = z.string().transform((value): Hex => `0x${value.slice(2)}`);
const addr = z.string().transform((value): Address => getAddress(value));

/** NYKNYC's agent API in memory. `lie` makes it dishonest in one way. */
function fakeApi(
  options: {
    lie?:
      | 'extra-owner-key'
      | 'other-hash'
      | 'other-owner'
      /** AG9 S11b: "included" in a transaction that doesn't carry the op / says success where it reverted. */
      | 'not-landed'
      | 'hides-revert';
    ownerKeys?: Guardian[];
    ownerKeysFrom?: number | null;
  } = {},
) {
  const state = {
    signer: null as Address | null,
    quotes: [] as { body: unknown; op: UserOp }[],
    sent: [] as Record<string, string>[],
    reports: [] as unknown[],
    calls: [] as string[],
    /** The chain's receipts (the fake chain reads this array): each honest send lands in its own transaction. */
    receipts: [] as {
      transactionHash: Hex;
      logs: ReturnType<typeof userOperationEventLog>[];
    }[],
  };
  const ownerKeys = options.ownerKeys ?? [phone.guardian];
  const view = () => {
    if (state.signer === null) throw new Error('not registered');
    const keys =
      options.lie === 'extra-owner-key'
        ? [...ownerKeys, ecdsaGuardian(privateKeyToAddress(generatePrivateKey()))]
        : ownerKeys;
    const wallet = createAgentWallet({
      agentId: accountIdToUint(AGENT_ID),
      agentSigner: state.signer,
      ownerGuardians: keys,
    });
    return {
      agent: { id: AGENT_ID, name: 'Payout bot', status: 'active', dailyLimitMicros: '1000000' },
      signer: state.signer,
      address: wallet.address,
      salt: wallet.salt,
      factory: wallet.factory,
      factoryData: wallet.factoryData,
      ownerWallet:
        options.lie === 'other-owner' ? '0x000000000000000000000000000000000000dEaD' : ownerWallet,
      ownerSalt: walletSalt(accountIdToUint(OWNER_ACCOUNT), LAUNCH_WALLET_INDEX),
      ownerKeys: keys.map(keyJson),
      ownerKeysFrom: options.ownerKeysFrom ?? null,
      deployedOn: [],
    };
  };
  const json = (status: number, body: unknown) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const fetch: Fetch = async (url, init) => {
    const { pathname } = new URL(url);
    const method = init.method ?? 'GET';
    state.calls.push(`${method} ${pathname}`);
    const headers = new Headers(init.headers);
    if (headers.get('authorization') !== `Bearer ${API_KEY}`)
      return json(401, { error: 'bad_api_key' });
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    if (pathname === '/api/agent/me')
      return json(200, {
        agent: { id: AGENT_ID, name: 'Payout bot', status: 'active', dailyLimitMicros: '1000000' },
        registered: state.signer !== null,
      });
    if (pathname === '/api/agent/register') {
      const { signer, proof } = z.object({ signer: addr, proof: hex }).parse(body);
      const ok = await verifySignerRegistration(
        { purpose: 'agent signer', account: AGENT_ID, signer },
        proof,
      );
      if (!ok) return json(400, { error: 'bad_proof' });
      state.signer = signer;
      return json(200, view());
    }
    if (state.signer === null) return json(404, { error: 'not_registered' });
    if (pathname === '/api/agent/wallet') return json(200, view());
    if (pathname === '/api/agent/quote') {
      const { chainId, userOp } = z.object({ chainId: z.int(), userOp: unsignedOp }).parse(body);
      const op: UserOp = applyGasQuote(
        {
          sender: getAddress(userOp.sender),
          nonce: BigInt(userOp.nonce),
          callData: hex.parse(userOp.callData),
          ...(userOp.factory === undefined
            ? {}
            : { factory: getAddress(userOp.factory), factoryData: hex.parse(userOp.factoryData) }),
          callGasLimit: 0n,
          verificationGasLimit: 0n,
          preVerificationGas: 0n,
          maxFeePerGas: 0n,
          maxPriorityFeePerGas: 0n,
          signature: '0x',
        },
        quoteFields,
      );
      state.quotes.push({ body, op });
      const hash =
        options.lie === 'other-hash'
          ? userOpHash({ ...op, callData: renewCall([phone.guardian]).data }, chainId)
          : userOpHash(op, chainId);
      return json(200, {
        quote: quoteFields,
        userOpHash: hash,
        payer: 'user',
        maxMicros: '420000',
        feeMicros: null,
        validUntil: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (pathname === '/api/agent/send') {
      const { userOp } = z.object({ userOp: z.record(z.string(), z.string()) }).parse(body);
      state.sent.push(userOp);
      const quoted = state.quotes.at(-1);
      if (quoted === undefined) return json(400, { error: 'no_quote' });
      const landed = userOpHash(quoted.op, SEPOLIA);
      state.receipts.push({
        transactionHash: `0x${'cd'.repeat(32)}`,
        logs:
          options.lie === 'not-landed'
            ? []
            : [
                userOperationEventLog({
                  userOpHash: landed,
                  sender: quoted.op.sender,
                  paymaster: getAddress(quoteFields.paymaster),
                  success: options.lie !== 'hides-revert',
                }),
              ],
      });
      return json(200, { userOpHash: landed });
    }
    if (pathname.startsWith('/api/agent/ops/'))
      return json(200, {
        status: 'included',
        success: true,
        transactionHash: `0x${'cd'.repeat(32)}`,
      });
    if (pathname === '/api/agent/messages') {
      state.reports.push(body);
      return json(200, { ok: true });
    }
    if (pathname === '/api/agent/activity') return json(200, { items: [], messages: [] });
    return json(404, { error: 'not_found' });
  };
  return { fetch, state };
}

async function open(
  api: ReturnType<typeof fakeApi>,
  extra: Partial<AgentOptions> & { privateKey?: Hex; chainWallets?: FakeWallet[] } = {},
) {
  const lines: string[] = [];
  const privateKey = extra.privateKey ?? generatePrivateKey();
  const chain = fakeChain(extra.chainWallets ?? [], { receipts: api.state.receipts });
  const wallet = await openWallet({
    apiKey: API_KEY,
    ownerWallet,
    key: { privateKey },
    fetch: api.fetch,
    client: () => chain,
    log: (line) => lines.push(line),
    wait: { timeoutMs: 1_000, pollMs: 1 },
    ...extra,
  });
  return { wallet, lines, privateKey };
}

describe('opening the agent wallet (spec §14.3)', () => {
  it('registers the key with its NyknycSigner proof and checks the wallet itself', async () => {
    const api = fakeApi();
    const { wallet, lines, privateKey } = await open(api);
    const signer = privateKeyToAddress(privateKey);
    expect(api.state.signer).toBe(signer);
    expect(wallet.signerAddress).toBe(signer);
    expect(wallet.address).toBe(
      createAgentWallet({
        agentId: accountIdToUint(AGENT_ID),
        agentSigner: signer,
        ownerGuardians: [phone.guardian],
      }).address,
    );
    expect(lines.join('\n')).toContain("the owner wallet's original keys");
    expect(lines.join('\n')).toContain(`NYKNYC_AGENT_WALLET=${wallet.address}`);
    // Reopening: no second registration.
    await open(api, { privateKey });
    expect(api.state.calls.filter((c) => c.endsWith('/register'))).toHaveLength(1);
  });

  it("refuses a lying API's extra key next to the owner's (deployed nowhere)", async () => {
    await expect(open(fakeApi({ lie: 'extra-owner-key' }))).rejects.toThrow(
      "aren't the owner wallet's keys",
    );
  });

  it('refuses an agent of another owner wallet than NYKNYC_OWNER_WALLET', async () => {
    await expect(open(fakeApi({ lie: 'other-owner' }))).rejects.toThrow('not NYKNYC_OWNER_WALLET');
  });

  it("checks the owner's on-chain list where the owner wallet is deployed", async () => {
    const laptop = makePasskey('agent-sdk.owner-laptop');
    const deployedOwner: FakeWallet = {
      address: ownerWallet,
      threshold: 100,
      entries: [
        { guardian: phone.guardian, weight: 100 },
        { guardian: laptop.guardian, weight: 100 },
      ],
    };
    // The API's list = the chain's: accepted.
    const honest = fakeApi({
      ownerKeys: [phone.guardian, laptop.guardian],
      ownerKeysFrom: SEPOLIA,
    });
    const { lines } = await open(honest, { chainWallets: [deployedOwner] });
    expect(lines.join('\n')).toContain("the owner wallet's keys on");
    // AG9 S5: registered before the owner added the laptop (unpinned, e.g. an env key): every key of the half is still
    // the owner's, so accepted.
    const before = await open(fakeApi(), { chainWallets: [deployedOwner] });
    expect(before.lines.join('\n')).toContain("the owner wallet's keys on");
    // A key the owner wallet doesn't list now (removed, or the API's own): refused.
    const removed = makePasskey('agent-sdk.owner-removed');
    await expect(
      open(fakeApi({ ownerKeys: [phone.guardian, removed.guardian], ownerKeysFrom: SEPOLIA }), {
        chainWallets: [deployedOwner],
      }),
    ).rejects.toThrow("aren't the owner wallet's keys");
  });

  it('compares only the address once the wallet was pinned', async () => {
    const api = fakeApi();
    const privateKey = generatePrivateKey();
    const { wallet } = await open(api, { privateKey });
    await expect(
      open(api, {
        privateKey,
        key: { privateKey, wallet: '0x1111111111111111111111111111111111111111' },
      }),
    ).rejects.toThrow('this key was checked with');
    const again = await open(api, { privateKey, key: { privateKey, wallet: wallet.address } });
    expect(again.lines.join('\n')).not.toContain('signers =');
  });
});

describe('AG9 S11b: "Done" only once the chain shows the op', () => {
  it('a transaction the API names that doesn’t carry the op: refused, never "Done"', async () => {
    const api = fakeApi({ lie: 'not-landed' });
    const { wallet, lines } = await open(api);
    await expect(wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '0.01' })).rejects.toThrow(
      "doesn't carry it: not trusting the answer",
    );
    expect(lines.join('\n')).not.toContain('Done on');
  });

  it('the API says success where the chain says reverted: the chain’s answer', async () => {
    const api = fakeApi({ lie: 'hides-revert' });
    const { wallet, lines } = await open(api);
    const result = await wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '0.01' });
    expect(result.success).toBe(false);
    expect(lines.join('\n')).toContain('FAILED on');
  });

  it('a transaction the RPC doesn’t have yet: waits, then says it isn’t confirmed', async () => {
    const api = fakeApi();
    const { wallet } = await open(api, { wait: { timeoutMs: 20, pollMs: 1 } });
    const receipts = api.state.receipts;
    const push = receipts.push.bind(receipts);
    // The RPC never sees the transaction.
    receipts.push = () => receipts.length;
    await expect(wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '0.01' })).rejects.toThrow(
      "doesn't show that transaction",
    );
    receipts.push = push;
  });
});

describe('E1: the agent key signs only hashes computed here (spec §14.1)', () => {
  it('signs the userOp hash itself, never its personal_sign form', async () => {
    const api = fakeApi();
    const { wallet, privateKey } = await open(api);
    const result = await wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '0.01' });
    expect(result.success).toBe(true);
    const sent = api.state.sent[0];
    const quoted = api.state.quotes[0]?.op;
    if (sent === undefined || quoted === undefined) throw new Error('nothing sent');
    const [entries] = decodeAbiParameters([{ type: 'bytes[]' }], hex.parse(sent['signature']));
    expect(entries).toHaveLength(1);
    const entry = entries[0] ?? '0x';
    expect(slice(entry, 0, 1)).toBe('0x00'); // index 0: the agent key
    const raw = slice(entry, 1);
    const hash = userOpHash(quoted, SEPOLIA);
    expect(await recoverAddress({ hash, signature: raw })).toBe(privateKeyToAddress(privateKey));
    expect(
      isAddressEqual(
        await recoverAddress({ hash: hashMessage({ raw: hash }), signature: raw }),
        privateKeyToAddress(privateKey),
      ),
    ).toBe(false);
  });

  it('signs a message over Kernel’s wrapped hash, never the message itself', async () => {
    const api = fakeApi();
    const { wallet, privateKey } = await open(api);
    const message = `0x${'ee'.repeat(32)}` as const; // a 32-byte value, the T5 trap
    const signature = await wallet.signMessage({
      chain: 'sepolia',
      message: { raw: message },
      allowPermit: true, // AG9 S6: 32 raw bytes need it
    });
    expect(
      signature.endsWith('6492649264926492649264926492649264926492649264926492649264926492'),
    ).toBe(true); // not deployed yet: ERC-6492
    const challenge = partnerMessageChallenge(wallet.address, SEPOLIA, {
      kind: 'personal_sign',
      message: { raw: message },
    });
    expect(challenge).not.toBe(hashMessage({ raw: message }));
    expect(api.state.reports).toEqual([
      { kind: 'message', chainId: SEPOLIA, summary: 'Signed 32 bytes of data' },
    ]);
    // The key isn't anywhere on the wallet object.
    const shown = `${JSON.stringify(wallet)} ${inspect(wallet, { depth: 5, showHidden: true })}`;
    expect(shown).not.toContain(privateKey.slice(2));
    expect(Object.isFrozen(wallet)).toBe(true);
  });
});

describe('what the SDK refuses before anything is quoted', () => {
  it("refuses a call that changes the wallet's keys (a tricked agent)", async () => {
    const api = fakeApi();
    const { wallet } = await open(api);
    const renew = renewCall([phone.guardian]);
    await expect(
      wallet.call({
        chain: 'sepolia',
        to: renew.to,
        abi: parseAbi(['function renew(uint24 threshold, uint48 delay, bytes guardians)']),
        functionName: 'renew',
        args: [100, 0, '0x'],
      }),
    ).rejects.toThrow('refused');
    await expect(
      wallet.call({
        chain: 'sepolia',
        to: wallet.address,
        abi: parseAbi(['function upgradeTo(address)']),
        functionName: 'upgradeTo',
        args: [RECIPIENT],
      }),
    ).rejects.toThrow('refused');
    expect(api.state.quotes).toHaveLength(0);
  });

  it('refuses a quote for another op (T1) and sends nothing', async () => {
    const api = fakeApi({ lie: 'other-hash' });
    const { wallet } = await open(api);
    await expect(wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '1' })).rejects.toThrow(
      'not signing it',
    );
    expect(api.state.sent).toHaveLength(0);
  });

  it('keeps to the allowed recipients, mainnets and sane amounts', async () => {
    const api = fakeApi();
    const { wallet } = await open(api, {
      allowedRecipients: ['0x00000000000000000000000000000000000000bB'],
    });
    await expect(wallet.send({ chain: 'sepolia', to: RECIPIENT, amount: '1' })).rejects.toThrow(
      "not in this agent's allowed recipients",
    );
    await expect(wallet.send({ chain: 'base', to: RECIPIENT, amount: '1' })).rejects.toThrow(
      'testnets only',
    );
    await expect(
      wallet.send({
        chain: 'sepolia',
        to: '0x00000000000000000000000000000000000000bB',
        amount: '0.0000001',
        token: 'USDC',
      }),
    ).rejects.toThrow('6 decimals');
    expect(api.state.quotes).toHaveLength(0);
  });

  it('applies the allow-list to the payee and spender inside a call, and asks allowPermit for approvals (AG9 S2)', async () => {
    const USDC = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
    const FRIEND = '0x00000000000000000000000000000000000000bB';
    const abi = parseAbi([
      'function transfer(address to, uint256 amount)',
      'function approve(address spender, uint256 amount)',
    ]);
    const listed = fakeApi();
    const { wallet } = await open(listed, { allowedRecipients: [USDC, FRIEND] });
    // The token is listed; the payee isn't: an injected model can't send it to anyone.
    await expect(
      wallet.call({
        chain: 'sepolia',
        to: USDC,
        abi,
        functionName: 'transfer',
        args: [RECIPIENT, 1n],
      }),
    ).rejects.toThrow(/pays 0x.*not in this agent's allowed recipients/);
    await expect(
      wallet.call({
        chain: 'sepolia',
        to: USDC,
        abi,
        functionName: 'approve',
        args: [RECIPIENT, 1n],
        allowPermit: true,
      }),
    ).rejects.toThrow("take the wallet's tokens");
    expect(listed.state.quotes).toHaveLength(0);

    const open2 = fakeApi();
    const { wallet: free } = await open(open2);
    await expect(
      free.call({
        chain: 'sepolia',
        to: USDC,
        abi,
        functionName: 'approve',
        args: [RECIPIENT, 1n],
      }),
    ).rejects.toThrow('allowPermit');
    expect(open2.state.quotes).toHaveLength(0);
  });

  it('refuses a raw 32-byte message unless allowPermit (AG9 S6)', async () => {
    const api = fakeApi();
    const { wallet } = await open(api);
    const digest = { raw: `0x${'ab'.repeat(32)}` as const };
    await expect(wallet.signMessage({ chain: 'sepolia', message: digest })).rejects.toThrow(
      '32 raw bytes',
    );
    await wallet.signMessage({ chain: 'sepolia', message: digest, allowPermit: true });
    await wallet.signMessage({ chain: 'sepolia', message: { raw: `0x${'ab'.repeat(31)}` } });
  });

  it('refuses a permit unless asked, and typed data for another network', async () => {
    const api = fakeApi();
    const { wallet } = await open(api);
    const permit = {
      domain: {
        name: 'USDC',
        version: '2',
        chainId: SEPOLIA,
        verifyingContract: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      },
      types: {
        Permit: [
          { name: 'owner', type: 'address' },
          { name: 'spender', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'nonce', type: 'uint256' },
          { name: 'deadline', type: 'uint256' },
        ],
      },
      primaryType: 'Permit',
      message: { owner: wallet.address, spender: RECIPIENT, value: 1n, nonce: 0n, deadline: 1n },
    } as const;
    await expect(wallet.signTypedData({ chain: 'sepolia', typedData: permit })).rejects.toThrow(
      'token permission',
    );
    await wallet.signTypedData({ chain: 'sepolia', typedData: permit, allowPermit: true });
    expect(api.state.reports).toEqual([
      {
        kind: 'typed-data',
        chainId: SEPOLIA,
        domain: permit.domain,
        primaryType: 'Permit',
        summary: 'Signed Permit for USDC',
      },
    ]);
    await expect(
      wallet.signTypedData({
        chain: 'sepolia',
        typedData: { ...permit, domain: { ...permit.domain, chainId: 1 } },
        allowPermit: true,
      }),
    ).rejects.toThrow('for network 1');
  });
});

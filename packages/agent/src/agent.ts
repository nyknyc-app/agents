// `@nyknyc/agent`: an AI agent's or program's own NYKNYC wallet (spec §14.3, AO1 = A). The agent's key is made and kept
// on this machine (key.ts, E3); the wallet's signers are that key and the owner's keys, so the owner can always take
// the money back or remove the agent with their own Face ID. Network fees come from the owner's NYKNYC gas balance
// within the agent's daily limit (AO2); the agent never holds ETH for gas.
//
// E1 (spec §14.1): the key signs only through wallet-core's `ecdsaSigner` (userOp hashes and Kernel's wrapped 1271
// hashes it computes, and its own registration). The wallet object never exposes the key, a viem account or a method
// that signs a given hash. Every action is logged in plain words (`log`, stderr by default: stdout may be a protocol,
// e.g. the MCP server's).
import {
  agentRecipientRefusal,
  ecdsaSigner,
  partnerMessageHash,
  readWalletOnChain,
} from '@nyknyc/wallet-core';
import type { Call, ChainConfig, Guardian } from '@nyknyc/wallet-core';
import type { Abi, Address, Hex, PublicClient, SignableMessage, TypedDataDefinition } from 'viem';
import { encodeFunctionData, getAddress, isAddress, isAddressEqual } from 'viem';
import { agentApi } from './api.ts';
import type { Activity, AgentApi, Fetch, WalletView } from './api.ts';
import { AGENT_CHAINS, agentChain, chainClients, chainName } from './chains.ts';
import type { ChainRef } from './chains.ts';
import { createKeyFile, loadKey } from './key.ts';
import type { KeySource } from './key.ts';
import {
  assertMessageAllowed,
  assertTypedDataAllowed,
  messageReport,
  oneLine,
  personalMessage,
  typedDataReport,
} from './messages.ts';
import { callEffect } from './describe.ts';
import { sendCalls } from './op.ts';
import type { OpDeps, OpResult } from './op.ts';
import { agentDeployment, checkOwnerKeys } from './owner-check.ts';
import type { Balance, Token } from './tokens.ts';
import {
  formatAmount,
  nativeToken,
  parseAmount,
  readBalances,
  resolveToken,
  transferCall,
} from './tokens.ts';

/** The testnet site (AO4: agents run on testnets until V14). */
export const DEFAULT_API_URL = 'https://new.nyknyc.app';

export type AgentOptions = {
  /** The agent's API key (`nyk_test_…`), made by the owner in the NYKNYC app. Lets it use the API; can't move money. */
  readonly apiKey: string;
  /** The owner's NYKNYC wallet address, as their app shows it. The SDK checks the agent wallet against it. */
  readonly ownerWallet: string;
  readonly key: KeySource;
  /** The NYKNYC site; default the testnet site https://new.nyknyc.app. */
  readonly apiUrl?: string | undefined;
  /** RPC per chain id; default each network's public RPC. */
  readonly rpcUrls?: ReadonlyMap<number, string> | undefined;
  /**
   * When set, `send` and `call` go only to these addresses (off-chain and weak against a stolen key, but it stops a
   * tricked agent: spec §14 "Prompt injection"). The wallet's balance is the real limit.
   */
  readonly allowedRecipients?: readonly string[] | undefined;
  /** Every action in plain words; default one line to stderr. */
  readonly log?: ((line: string) => void) | undefined;
  readonly fetch?: Fetch | undefined;
  /** A client per network instead of `rpcUrls` (tests, the e2e's anvil fork). */
  readonly client?: ((chain: ChainConfig) => PublicClient) | undefined;
  /** How long `send` / `call` wait for the op to land (default 120 s, asking every 2 s). */
  readonly wait?: { readonly timeoutMs?: number; readonly pollMs?: number } | undefined;
};

export type SendArgs = {
  readonly chain: ChainRef;
  readonly to: string;
  /** Decimal string in the token's units, e.g. "0.01". */
  readonly amount: string;
  /** Default the network's coin (ETH); "USDC" / "USDT" or an ERC-20 address. */
  readonly token?: string | undefined;
  /** A dapp that pays agents' fees ("Pay for agents too"); else the owner pays. */
  readonly appId?: string | undefined;
};

export type CallArgs = {
  readonly chain: ChainRef;
  readonly to: string;
  readonly abi: Abi;
  readonly functionName: string;
  readonly args?: readonly unknown[] | undefined;
  /** The network's coin sent with the call, decimal string (e.g. "0.001"); default none. */
  readonly value?: string | undefined;
  readonly appId?: string | undefined;
  /**
   * Lets the call give a token approval (`approve`, `increaseAllowance`, `setApprovalForAll`, Permit2's `approve`) to a
   * spender not on the allow-list (AG9 S2): pass it only when the agent really means to let that contract take tokens.
   */
  readonly allowPermit?: boolean | undefined;
};

export type Signer = {
  readonly kind: 'agent' | 'owner passkey' | 'owner key';
  readonly id: string;
};

export type AgentWallet = {
  /** The agent wallet's address, the same on every network. */
  readonly address: Address;
  /** The address of this agent's key (index 0 in the wallet's list). Public: it isn't the key. */
  readonly signerAddress: Address;
  readonly ownerWallet: Address;
  readonly agentId: string;
  readonly agentName: string;
  /** The networks the wallet works on (names). */
  readonly chains: readonly string[];
  balances(args: { chain: ChainRef; tokens?: readonly string[] }): Promise<Balance[]>;
  send(args: SendArgs): Promise<OpResult>;
  call(args: CallArgs): Promise<OpResult>;
  /** ERC-1271 (6492 before the wallet is on that network): verifiers check it with the wallet's address. */
  /**
   * A raw 32-byte message (`{ raw }` of exactly 32 bytes) is refused unless `allowPermit`: some protocols take a
   * signature over `hashMessage(digest)` as an order (AG9 S6).
   */
  signMessage(args: {
    chain: ChainRef;
    message: SignableMessage;
    allowPermit?: boolean;
  }): Promise<Hex>;
  signTypedData(args: {
    chain: ChainRef;
    typedData: TypedDataDefinition;
    allowPermit?: boolean;
  }): Promise<Hex>;
  /** Who can sign for the wallet on `chain`, read on-chain (the original list where it isn't deployed yet). */
  signers(args: { chain: ChainRef }): Promise<Signer[]>;
  activity(): Promise<Activity>;
};

const usd = (micros: bigint) => `$${(Number(micros) / 1e6).toFixed(4)}`;

/** Makes a new key file (mode 0600; refuses an existing one), registers the key with NYKNYC and opens the wallet. */
export async function createWallet(
  options: AgentOptions & { readonly key: { readonly file: string } },
): Promise<AgentWallet> {
  await createKeyFile(options.key.file);
  (options.log ?? defaultLog)(
    `Made a new agent key in ${options.key.file} (keep it secret: it can move the wallet's money)`,
  );
  return openWallet(options);
}

function defaultLog(line: string): void {
  console.error(`[nyknyc] ${line}`);
}

/** Opens the agent's wallet: registers the key on first use, checks the wallet (owner-check.ts), pins it. */
export async function openWallet(options: AgentOptions): Promise<AgentWallet> {
  const log = options.log ?? defaultLog;
  if (!isAddress(options.ownerWallet, { strict: false }))
    throw new Error('NYKNYC_OWNER_WALLET is not an address (copy it from the owner’s NYKNYC app)');
  const ownerWallet = getAddress(options.ownerWallet);
  const allowed = (options.allowedRecipients ?? []).map((value) => {
    if (!isAddress(value, { strict: false }))
      throw new Error(`allowed recipient ${value} is not an address`);
    return getAddress(value);
  });
  const api: AgentApi = agentApi({
    baseUrl: options.apiUrl ?? DEFAULT_API_URL,
    apiKey: options.apiKey,
    fetch: options.fetch ?? ((url, init) => fetch(url, init)),
  });
  const key = await loadKey(options.key);
  const signer = ecdsaSigner(key.privateKey);
  const client = options.client ?? chainClients(options.rpcUrls ?? new Map());

  let view: WalletView | null = await api.wallet();
  if (view === null) {
    // First use of this API key: register the key with its NyknycSigner proof for this agent (E1 case 3).
    const { agent } = await api.me();
    view = await api.register({
      signer: signer.address,
      proof: await signer.signRegistration({ purpose: 'agent signer', account: agent.id }),
    });
    log(
      `Registered this agent's key ${signer.address} with NYKNYC as agent "${oneLine(agent.name, 60)}"`,
    );
  }
  const deployment = agentDeployment(view, signer.address);
  const check = await checkOwnerKeys({
    view,
    ownerWallet,
    pinned: key.wallet,
    chains: AGENT_CHAINS,
    client,
  });
  if (check.kind !== 'pinned') {
    const how =
      check.kind === 'on-chain'
        ? `the owner wallet's keys on ${chainName(check.chain)}`
        : "the owner wallet's original keys";
    log(
      `Agent wallet ${deployment.address}: signers = this agent's key ${signer.address} + ${String(view.ownerKeys.length)} key(s) of the owner wallet ${ownerWallet} (checked against ${how})`,
    );
    const pinned = await key.pin(deployment.address);
    if (pinned === 'env')
      log(`Set NYKNYC_AGENT_WALLET=${deployment.address} so later runs only compare this address`);
    if (pinned === 'unwritable')
      log(
        `Couldn't write the checked wallet into the key file (its directory is read-only): set NYKNYC_AGENT_WALLET=${deployment.address} so later runs only compare this address`,
      );
  }
  if (view.agent.status === 'paused')
    log('The owner paused this agent: it can read, but nothing can be sent until they resume it');
  if (view.agent.turnedOn === false)
    log(
      `Waiting for the owner to turn this agent on: NYKNYC app → Settings → Agents → "${oneLine(view.agent.name, 60)}" → Turn on (one Face ID). The app shows the agent key; it must be ${signer.address}`,
    );

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const opDeps: OpDeps = {
    api,
    signer,
    deployment,
    client,
    wait: { timeoutMs: options.wait?.timeoutMs ?? 120_000, pollMs: options.wait?.pollMs ?? 2_000 },
    sleep,
  };

  function recipient(value: string, what: string): Address {
    if (!isAddress(value, { strict: false })) throw new Error(`${what} ${value} is not an address`);
    const to = getAddress(value);
    if (allowed.length > 0 && !allowed.some((a) => isAddressEqual(a, to)))
      throw new Error(`refused: ${to} is not in this agent's allowed recipients`);
    return to;
  }

  /** AG9 S2: a contract call's own payees and spenders, decoded from its bytes (wallet-core `agentRecipientRefusal`). */
  function assertCallAllowed(call: Call, allowPermit: boolean): void {
    const refusal = agentRecipientRefusal([call], { allowed, allowPermit });
    if (refusal !== null) throw new Error(`refused: ${refusal}`);
  }

  function done(result: OpResult, chain: ChainConfig, what: string): OpResult {
    const fee = `fee at most ${usd(result.maxFeeMicros)}, paid by ${result.payer === 'owner' ? "the owner's NYKNYC gas balance" : 'the dapp'}`;
    if (result.success)
      log(`Done on ${chainName(chain)}: ${what} (transaction ${result.transactionHash}; ${fee})`);
    else
      log(
        `FAILED on ${chainName(chain)}: ${what}. The op was included but its call reverted (transaction ${result.transactionHash}; ${fee})`,
      );
    return result;
  }

  async function messageReportBestEffort(report: Parameters<AgentApi['reportMessage']>[0] | null) {
    if (report === null) return;
    try {
      await api.reportMessage(report);
    } catch (error) {
      log(
        `(couldn't report the signature to NYKNYC: ${error instanceof Error ? error.message : 'unknown error'})`,
      );
    }
  }

  async function walletList(
    chain: ChainConfig,
  ): Promise<{ deployed: boolean; guardians: Guardian[] }> {
    const read = await readWalletOnChain(client(chain), deployment);
    return { deployed: read.wallet.deployed, guardians: read.guardians };
  }

  const wallet: AgentWallet = {
    address: deployment.address,
    signerAddress: signer.address,
    ownerWallet,
    agentId: view.agent.id,
    agentName: view.agent.name,
    chains: AGENT_CHAINS.map(chainName),

    async balances(args) {
      const chain = agentChain(args.chain);
      const extra: Token[] = [];
      for (const token of args.tokens ?? [])
        extra.push(await resolveToken(chain, client(chain), token));
      return readBalances(chain, client(chain), deployment.address, extra);
    },

    async send(args) {
      const chain = agentChain(args.chain);
      const to = recipient(args.to, 'recipient');
      const token = await resolveToken(chain, client(chain), args.token);
      const raw = parseAmount(args.amount, token);
      const what = `send ${formatAmount(raw, token)} ${token.symbol} to ${to}`;
      log(`Sending on ${chainName(chain)}: ${what}`);
      return done(
        await sendCalls(opDeps, chain, [transferCall(token, to, raw)], { appId: args.appId }),
        chain,
        what,
      );
    },

    async call(args) {
      const chain = agentChain(args.chain);
      const to = recipient(args.to, 'contract');
      const value = args.value === undefined ? 0n : parseAmount(args.value, nativeToken(chain));
      const data = encodeFunctionData({
        abi: args.abi,
        functionName: args.functionName,
        args: args.args ?? [],
      });
      const contractCall: Call = { to, value, data };
      assertCallAllowed(contractCall, args.allowPermit === true);
      const what = `call ${oneLine(args.functionName, 60)} on ${to}${value === 0n ? '' : ` with ${formatAmount(value, nativeToken(chain))} ${nativeToken(chain).symbol}`}${callEffect(contractCall)}`;
      log(`Calling on ${chainName(chain)}: ${what}`);
      return done(
        await sendCalls(opDeps, chain, [contractCall], { appId: args.appId }),
        chain,
        what,
      );
    },

    async signMessage(args) {
      const chain = agentChain(args.chain);
      assertMessageAllowed(args.message, args.allowPermit === true);
      const message = personalMessage(args.message);
      const report = messageReport(chain, args.message);
      const { deployed, guardians } = await walletList(chain);
      const signature = await signer.signMessage({
        wallet: { deployment, deployed },
        chainId: chain.chain.id,
        message,
        guardians,
      });
      log(`${report.summary} on ${chainName(chain)} (hash ${partnerMessageHash(message)})`);
      await messageReportBestEffort(report);
      return signature;
    },

    async signTypedData(args) {
      const chain = agentChain(args.chain);
      assertTypedDataAllowed(chain, args.typedData, args.allowPermit === true);
      const message = { kind: 'typed_data', typedData: args.typedData } as const;
      const { deployed, guardians } = await walletList(chain);
      const signature = await signer.signMessage({
        wallet: { deployment, deployed },
        chainId: chain.chain.id,
        message,
        guardians,
      });
      const report = typedDataReport(chain, args.typedData);
      log(
        `${report?.summary ?? `Signed typed data ${oneLine(args.typedData.primaryType, 60)}`} on ${chainName(chain)} (hash ${partnerMessageHash(message)})`,
      );
      await messageReportBestEffort(report);
      return signature;
    },

    async signers(args) {
      const chain = agentChain(args.chain);
      const { guardians } = await walletList(chain);
      return guardians.map((guardian): Signer => {
        if (guardian.type === 'ecdsa')
          return isAddressEqual(guardian.address, signer.address)
            ? { kind: 'agent', id: guardian.address }
            : { kind: 'owner key', id: guardian.address };
        return { kind: 'owner passkey', id: guardian.authenticatorIdHash };
      });
    },

    activity: () => api.activity(),
  };
  return Object.freeze(wallet);
}

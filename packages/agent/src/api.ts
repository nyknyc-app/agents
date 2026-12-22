// The agent's side of NYKNYC's API (`/api/agent/…`, spec §14.3; apps/api `agents/agent-routes.ts`). Every answer is
// parsed with zod; nothing from here is trusted with the wallet: the SDK checks the wallet view itself (owner-check.ts),
// builds every op itself and uses only gas + paymaster fields of a quote (T1). The API key goes only into the
// Authorization header, never into a URL, a log line or an error message.
import type { Address, Hex } from 'viem';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';
import { refusalText } from './refusals.ts';

/** `fetch` as the SDK uses it; a test or the e2e passes its own (e.g. an in-process API). */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The API said no: `code` is its error code (`agent_paused`, `agent_daily_limit`, …), the message plain words. */
export class ApiRefusal extends Error {
  readonly code: string;
  readonly status: number;
  constructor(status: number, code: string) {
    super(refusalText(code, status));
    this.name = 'ApiRefusal';
    this.code = code;
    this.status = status;
  }
}

const address = z
  .string()
  .refine((value) => isAddress(value, { strict: false }), 'not an address')
  .transform((value) => getAddress(value));
const hex = z
  .string()
  .regex(/^0x([0-9a-fA-F]{2})*$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const hash = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const micros = z
  .string()
  .regex(/^\d{1,30}$/)
  .transform((value) => BigInt(value));

/** One of the owner's keys as the API put it into the agent wallet (apps/api `agents/view.ts` `guardianView`). */
const ownerKeyJson = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ecdsa'), address }),
  z.object({
    type: z.literal('passkey'),
    x: hash.transform((value) => BigInt(value)),
    y: hash.transform((value) => BigInt(value)),
    authenticatorIdHash: hash,
  }),
]);

const agentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(['active', 'paused', 'revoked']),
  dailyLimitMicros: micros,
  /** AG9: false until the owner turned the agent on with their key (absent from an older API). */
  turnedOn: z.boolean().optional(),
});
const meSchema = z.object({ agent: agentSchema, registered: z.boolean() });
export type AgentMe = z.output<typeof meSchema>;

export const walletViewSchema = z.object({
  agent: agentSchema,
  signer: address,
  address,
  salt: hash,
  factory: address,
  factoryData: hex,
  ownerWallet: address,
  ownerSalt: hash,
  ownerKeys: z.array(ownerKeyJson).min(1),
  ownerKeysFrom: z.int().positive().nullable(),
  deployedOn: z.array(z.int().positive()),
});
export type WalletView = z.output<typeof walletViewSchema>;

const quoteAnswerSchema = z.object({
  /** Only gas + paymaster fields; wallet-core's `applyGasQuote` parses them again and copies nothing else. */
  quote: z.unknown(),
  userOpHash: hash,
  payer: z.enum(['sponsor', 'user']),
  maxMicros: micros,
  validUntil: z.iso.datetime(),
});
export type QuoteAnswer = z.output<typeof quoteAnswerSchema>;

const opStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('included'), success: z.boolean(), transactionHash: hash }),
]);
export type OpStatus = z.output<typeof opStatusSchema>;

/** The wallet's sent ops, as the app's Activity (apps/api `activity/list.ts`); only what the SDK shows. */
const activitySchema = z.object({
  items: z.array(
    z.looseObject({
      chainId: z.int(),
      userOpHash: hash,
      status: z.string(),
      transactionHash: hash.nullable(),
      chargedMicros: micros.nullable(),
      createdAt: z.string(),
    }),
  ),
  messages: z.array(
    z.looseObject({
      chainId: z.int(),
      kind: z.string(),
      summary: z.string(),
      createdAt: z.string(),
    }),
  ),
});
export type Activity = z.output<typeof activitySchema>;

const errorSchema = z.object({ error: z.string().regex(/^[a-z0-9_]{1,64}$/) });

/** The unsigned op as the quote takes it (apps/api `paymaster/user-op-json.ts` `unsignedOpSchema`). */
export type UnsignedOpJson = {
  readonly sender: Address;
  readonly nonce: Hex;
  readonly callData: Hex;
  readonly factory?: Address;
  readonly factoryData?: Hex;
};

/** The EIP-712 domain fields the API keeps (apps/api `agents/messages.ts`), nothing else. */
export type ReportedDomain = {
  readonly name?: string;
  readonly version?: string;
  readonly chainId?: number;
  readonly verifyingContract?: Address;
  readonly salt?: Hex;
};

export type MessageReport =
  | { readonly kind: 'message'; readonly chainId: number; readonly summary: string }
  | {
      readonly kind: 'typed-data';
      readonly chainId: number;
      readonly summary: string;
      readonly domain: ReportedDomain;
      readonly primaryType: string;
    };

export type AgentApi = {
  /** The agent this key belongs to (also before registering). */
  me(): Promise<AgentMe>;
  register(body: { signer: Address; proof: Hex }): Promise<WalletView>;
  /** The wallet view, or null before the agent registered its key (404 `not_registered`). */
  wallet(): Promise<WalletView | null>;
  quote(body: { chainId: number; appId?: string; userOp: UnsignedOpJson }): Promise<QuoteAnswer>;
  send(body: { chainId: number; userOp: Record<string, string> }): Promise<Hex>;
  op(chainId: number, userOpHash: Hex): Promise<OpStatus>;
  activity(): Promise<Activity>;
  reportMessage(body: MessageReport): Promise<void>;
};

/** `baseUrl` = the site, e.g. `https://new.nyknyc.app` (the API lives under `/api`). */
export function agentApi(args: {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetch: Fetch;
}): AgentApi {
  const root = new URL('/api/agent/', args.baseUrl);
  if (root.protocol !== 'https:' && root.hostname !== '127.0.0.1' && root.hostname !== 'localhost')
    throw new Error('the NYKNYC API URL must be https (http only for localhost)');
  if (!/^nyk_test_[A-Za-z0-9_-]{43}$/.test(args.apiKey))
    throw new Error('NYKNYC_API_KEY is not a NYKNYC agent key (it starts with nyk_test_)');

  async function call<T extends z.ZodType>(
    method: 'GET' | 'POST',
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const headers: Record<string, string> = { authorization: `Bearer ${args.apiKey}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await args.fetch(new URL(path, root).toString(), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
      });
    } catch {
      throw new Error(`couldn't reach the NYKNYC API at ${root.origin}`);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) {
      const error = errorSchema.safeParse(json);
      throw new ApiRefusal(res.status, error.success ? error.data.error : 'unknown');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new Error(`the NYKNYC API gave an answer the SDK can't read (${path})`);
    return parsed.data;
  }

  const ok = z.object({ ok: z.literal(true) });
  return {
    me: () => call('GET', 'me', meSchema),
    register: (body) => call('POST', 'register', walletViewSchema, body),
    async wallet() {
      try {
        return await call('GET', 'wallet', walletViewSchema);
      } catch (error) {
        if (error instanceof ApiRefusal && error.code === 'not_registered') return null;
        throw error;
      }
    },
    quote: (body) => call('POST', 'quote', quoteAnswerSchema, body),
    async send(body) {
      return (await call('POST', 'send', z.object({ userOpHash: hash }), body)).userOpHash;
    },
    op: (chainId, userOpHash) =>
      call('GET', `ops/${userOpHash}?chainId=${String(chainId)}`, opStatusSchema),
    activity: () => call('GET', 'activity', activitySchema),
    async reportMessage(body) {
      await call('POST', 'messages', ok, body);
    },
  };
}

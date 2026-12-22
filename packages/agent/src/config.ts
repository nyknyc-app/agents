// `optionsFromEnv`: the SDK's settings from environment variables, checked with zod (errors name the variable, never
// its value: the key and the API key are secrets).
//   NYKNYC_API_KEY        the agent's API key (nyk_test_…), from the owner's NYKNYC app
//   NYKNYC_OWNER_WALLET   the owner's NYKNYC wallet address (the SDK checks the agent wallet against it)
//   NYKNYC_AGENT_KEY_FILE a key file made by createWallet (preferred), or
//   NYKNYC_AGENT_KEY      the agent's private key itself (+ NYKNYC_AGENT_WALLET once checked; also read with a key file
//                         the SDK can't write to, AG9 S4)
//   NYKNYC_API_URL        default https://new.nyknyc.app (the testnet site)
//   NYKNYC_RPC_SEPOLIA, NYKNYC_RPC_ARBITRUM_SEPOLIA, NYKNYC_RPC_BASE_SEPOLIA  optional RPC URLs
//   NYKNYC_ALLOWED_RECIPIENTS  optional comma-separated addresses `send` / `call` may go to
import { z } from 'zod';
import type { AgentOptions } from './agent.ts';
import { AGENT_CHAINS, rpcEnvName } from './chains.ts';

const optional = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()));

function read<T>(env: NodeJS.ProcessEnv, name: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(env[name]);
  if (!parsed.success) throw new Error(`${name} is missing or not valid`);
  return parsed.data;
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): AgentOptions {
  const apiKey = read(env, 'NYKNYC_API_KEY', z.string().trim().min(1));
  const ownerWallet = read(env, 'NYKNYC_OWNER_WALLET', z.string().trim().min(1));
  const file = read(env, 'NYKNYC_AGENT_KEY_FILE', optional);
  const privateKey = read(env, 'NYKNYC_AGENT_KEY', optional);
  if ((file === undefined) === (privateKey === undefined))
    throw new Error('set exactly one of NYKNYC_AGENT_KEY_FILE and NYKNYC_AGENT_KEY');
  const wallet = read(env, 'NYKNYC_AGENT_WALLET', optional);
  const rpcUrls = new Map<number, string>();
  for (const chain of AGENT_CHAINS) {
    const url = read(env, rpcEnvName(chain), optional.pipe(z.url().optional()));
    if (url !== undefined) rpcUrls.set(chain.chain.id, url);
  }
  const recipients = read(env, 'NYKNYC_ALLOWED_RECIPIENTS', optional);
  const apiUrl = read(env, 'NYKNYC_API_URL', optional.pipe(z.url().optional()));
  return {
    apiKey,
    ownerWallet,
    key: file !== undefined ? { file, wallet } : { privateKey: privateKey ?? '', wallet },
    apiUrl,
    rpcUrls,
    allowedRecipients: recipients?.split(',').map((value) => value.trim()),
  };
}

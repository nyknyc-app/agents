// The MCP server's settings: the SDK's own (`optionsFromEnv`: NYKNYC_API_KEY, NYKNYC_OWNER_WALLET,
// NYKNYC_AGENT_KEY_FILE or NYKNYC_AGENT_KEY, NYKNYC_API_URL, NYKNYC_RPC_<NAME>, NYKNYC_ALLOWED_RECIPIENTS) plus one of
// its own:
//   NYKNYC_MCP_ALLOW_PERMIT  "1" lets `sign_message` sign token permits (EIP-2612 / Permit2), which move tokens, and
//                            `call_contract` give token approvals to a spender not on NYKNYC_ALLOWED_RECIPIENTS (AG9
//                            S2). Off by
//                            default and set by the human on this machine, never by the model: a page that talks the
//                            model into signing a permit could otherwise take the wallet's tokens (spec §14.4).
// Errors name the variable, never its value (the key and the API key are secrets).
import type { AgentOptions } from '@nyknyc/agent';
import { optionsFromEnv } from '@nyknyc/agent';
import { z } from 'zod';

export type Settings = {
  readonly agent: AgentOptions;
  readonly allowPermit: boolean;
};

const flag = z
  .enum(['', '0', '1'])
  .optional()
  .transform((value) => value === '1');

export function settingsFromEnv(env: NodeJS.ProcessEnv): Settings {
  const agent = optionsFromEnv(env);
  const permit = flag.safeParse(env['NYKNYC_MCP_ALLOW_PERMIT']?.trim());
  if (!permit.success) throw new Error('NYKNYC_MCP_ALLOW_PERMIT must be 0 or 1');
  return { agent, allowPermit: permit.data };
}

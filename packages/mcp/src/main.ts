#!/usr/bin/env node
// `nyknyc-mcp`: NYKNYC's MCP server for an AI agent's own wallet, local, over stdio (AG5). The agent's key stays on
// this machine (the SDK's key file); there is no hosted version (it would hold keys). Settings from the environment
// (settings.ts); a missing one is reported by the first tool call. stdout is the protocol: everything else, including
// the SDK's plain-words log of every action, goes to stderr.
//
//   claude mcp add nyknyc --env NYKNYC_API_KEY=nyk_test_… --env NYKNYC_OWNER_WALLET=0x… \
//     --env NYKNYC_AGENT_KEY_FILE=$HOME/.nyknyc/agent-key.json -- node /path/to/packages/mcp/src/main.ts
import { mcpServer } from './server.ts';
import { settingsFromEnv } from './settings.ts';
import { SERVER_INFO } from './info.ts';
import { serveStdio } from './stdio.ts';
import { agentTools } from './tools.ts';
import { walletSource } from './wallet-source.ts';

// A stray console.log anywhere below would break the protocol: send it to stderr.
/* eslint-disable no-console -- the only place that touches these: pointing them at stderr */
console.log = console.error;
console.info = console.error;
console.debug = console.error;
/* eslint-enable no-console */

const log = (line: string) => {
  process.stderr.write(`[nyknyc] ${line}\n`);
};
const settings = () => {
  const loaded = settingsFromEnv(process.env);
  return { ...loaded, agent: { ...loaded.agent, log } };
};
const server = mcpServer({
  info: SERVER_INFO,
  tools: agentTools({ wallet: walletSource(() => settings().agent), settings }),
  log,
});
await serveStdio(server, process.stdin, process.stdout);

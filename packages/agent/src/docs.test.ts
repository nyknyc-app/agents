// The agent docs (docs/agents/, served as nyknyc.app/agents/*.md and llms.txt, AG6) against this SDK: the settings,
// the networks, the error codes and the wallet's members named there are exactly the SDK's. A change here that the
// docs don't follow fails this test.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AgentWallet } from './agent.ts';
import { AGENT_CHAINS, chainName, rpcEnvName } from './chains.ts';
import { REFUSAL_CODES } from './refusals.ts';

const read = (name: string) =>
  readFileSync(new URL(`../../../docs/agents/${name}`, import.meta.url), 'utf8');
const guide = read('guide.md');
const node = read('node.md');

/** Every member of AgentWallet: the `satisfies` and the type check below keep it complete. */
const MEMBERS = [
  'address',
  'signerAddress',
  'ownerWallet',
  'agentId',
  'agentName',
  'chains',
  'balances',
  'send',
  'call',
  'signMessage',
  'signTypedData',
  'signers',
  'activity',
] as const satisfies readonly (keyof AgentWallet)[];
type Missing = Exclude<keyof AgentWallet, (typeof MEMBERS)[number]>;
const complete: [Missing] extends [never] ? true : Missing = true;

/** The settings optionsFromEnv reads (config.ts), and the MCP server's own one. */
const SDK_SETTINGS = [
  'NYKNYC_API_KEY',
  'NYKNYC_OWNER_WALLET',
  'NYKNYC_AGENT_KEY_FILE',
  'NYKNYC_AGENT_KEY',
  'NYKNYC_AGENT_WALLET',
  'NYKNYC_API_URL',
  'NYKNYC_ALLOWED_RECIPIENTS',
  ...AGENT_CHAINS.map(rpcEnvName),
];
const settingsIn = (text: string) => new Set(text.match(/NYKNYC_[A-Z_]+/g) ?? []);

describe('docs/agents against the SDK', () => {
  it('node.md documents every member of the wallet', () => {
    expect(complete).toBe(true);
    for (const member of MEMBERS) expect(node).toContain(`\`${member}`);
  });

  it('node.md names exactly the settings optionsFromEnv reads', () => {
    expect([...settingsIn(node)].sort()).toEqual([...SDK_SETTINGS].sort());
    const source = readFileSync(new URL('./config.ts', import.meta.url), 'utf8');
    for (const name of settingsIn(source))
      if (name !== 'NYKNYC_RPC_') expect(SDK_SETTINGS).toContain(name);
  });

  it('guide.md lists every network with its name and chain id, and only those', () => {
    for (const chain of AGENT_CHAINS)
      expect(guide).toMatch(
        new RegExp(
          `\\| \`${chainName(chain)}\` +\\| ${chain.chain.name} +\\| ${String(chain.chain.id)} `,
        ),
      );
    const rows = guide.match(/^\| `[a-z-]+` +\| [^|]+\| \d+ /gm) ?? [];
    expect(rows).toHaveLength(AGENT_CHAINS.length);
  });

  it("guide.md's error table has exactly the API's codes the SDK explains", () => {
    const section = guide.slice(guide.indexOf('## Errors'));
    const codes = [...section.matchAll(/^\| `([a-z_]+)` /gm)].map((m) => m[1]);
    expect(codes.sort()).toEqual([...REFUSAL_CODES].sort());
  });

  it('the guide and llms.txt use the testnet names the SDK takes', () => {
    const llms = read('llms.txt');
    for (const chain of AGENT_CHAINS) expect(llms).toContain(`\`${chainName(chain)}\``);
  });
});

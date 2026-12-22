// The agent docs (docs/agents/mcp.md and llms.txt, served on nyknyc.app, AG6) against this server: the tools and their
// inputs named there are exactly the server's, and the server's own setting is documented.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { agentTools } from './tools.ts';

const read = (name: string) =>
  readFileSync(new URL(`../../../docs/agents/${name}`, import.meta.url), 'utf8');
const mcp = read('mcp.md');
const tools = agentTools({
  wallet: () => Promise.reject(new Error('not used')),
  settings: () => {
    throw new Error('not used');
  },
});

describe('docs/agents/mcp.md against the server', () => {
  it("the tool table has exactly the server's tools, each with its inputs", () => {
    const rows = [...mcp.matchAll(/^\| `([a-z_]+)` +\| ([^|]+)\|/gm)];
    expect(rows.map((row) => row[1]).sort()).toEqual(tools.map((tool) => tool.name).sort());
    for (const tool of tools) {
      const inputs = rows.find((row) => row[1] === tool.name)?.[2] ?? '';
      const properties = Object.keys(
        z.record(z.string(), z.unknown()).parse(tool.inputSchema['properties'] ?? {}),
      );
      for (const name of properties) expect(inputs, tool.name).toContain(`\`${name}`);
    }
  });

  it('llms.txt names every tool', () => {
    const llms = read('llms.txt');
    for (const tool of tools) expect(llms).toContain(`\`${tool.name}\``);
  });

  it('documents NYKNYC_MCP_ALLOW_PERMIT, off by default', () => {
    expect(mcp).toContain('`NYKNYC_MCP_ALLOW_PERMIT=1`');
    expect(mcp).toMatch(/Off by default/);
  });
});

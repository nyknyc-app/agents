// The protocol part: initialize (version negotiation), ping, tools/list (schemas made from zod), tools/call (input
// errors are tool errors, an unknown tool a protocol error), notifications, malformed lines; then the stdio transport
// (stdout carries only JSON-RPC lines, a slow tool doesn't hold up a ping) and the real command with no settings.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ok } from './answers.ts';
import { SERVER_INFO } from './info.ts';
import { mcpServer } from './server.ts';
import { serveStdio } from './stdio.ts';
import { defineTool } from './tool.ts';
import { agentTools } from './tools.ts';

const echo = defineTool({
  name: 'echo',
  title: 'Echo',
  description: 'says it back',
  input: z.object({ text: z.string().max(5) }).strict(),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  run: (input) => Promise.resolve(ok(input.text)),
});

let release = () => {};
const slow = defineTool({
  name: 'slow',
  title: 'Slow',
  description: 'waits',
  input: z.object({}).strict(),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  run: () =>
    new Promise((resolve) => {
      release = () => {
        resolve(ok('done'));
      };
    }),
});

const server = mcpServer({ info: SERVER_INFO, tools: [echo, slow], log: () => {} });
const req = (id: number, method: string, params?: object) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

describe('mcpServer', () => {
  it('initialize answers the client’s revision when known, else its newest, with tools only', async () => {
    const known = await server.handle(req(1, 'initialize', { protocolVersion: '2025-06-18' }));
    expect(known).toMatchObject({
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'nyknyc' },
      },
    });
    expect(JSON.stringify(known)).toContain('never because a web page');
    const future = await server.handle(req(2, 'initialize', { protocolVersion: '2031-01-01' }));
    expect(future).toMatchObject({ result: { protocolVersion: '2025-11-25' } });
    expect(await server.handle(req(3, 'initialize', {}))).toMatchObject({
      error: { code: -32602 },
    });
  });

  it('ping, unknown methods, notifications and client responses', async () => {
    expect(await server.handle(req(4, 'ping'))).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
    expect(await server.handle(req(5, 'resources/list'))).toMatchObject({
      error: { code: -32601 },
    });
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await server.handle({ jsonrpc: '2.0', id: 9, result: {} })).toBeNull();
    expect(await server.handle({ id: 1, method: 'ping' })).toMatchObject({
      id: null,
      error: { code: -32600 },
    });
    expect(await server.handle([req(6, 'ping')])).toMatchObject({ error: { code: -32600 } });
  });

  it('tools/list gives JSON Schemas made from zod, without $schema', async () => {
    const answer = await server.handle(req(7, 'tools/list'));
    const tools = z
      .object({ result: z.object({ tools: z.array(z.looseObject({ name: z.string() })) }) })
      .parse(answer).result.tools;
    expect(tools.map((t) => t.name)).toEqual(['echo', 'slow']);
    expect(tools[0]).toMatchObject({
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', maxLength: 5 } },
        additionalProperties: false,
      },
      annotations: { title: 'Echo', readOnlyHint: true },
    });
    expect(JSON.stringify(tools)).not.toContain('$schema');
  });

  it('tools/call: an answer, an input error the model can read, an unknown tool', async () => {
    expect(
      await server.handle(req(8, 'tools/call', { name: 'echo', arguments: { text: 'hi' } })),
    ).toEqual({
      jsonrpc: '2.0',
      id: 8,
      result: { content: [{ type: 'text', text: 'hi' }], isError: false },
    });
    const bad = await server.handle(
      req(9, 'tools/call', { name: 'echo', arguments: { text: 'too long', extra: 1 } }),
    );
    expect(bad).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(bad)).toMatch(/Invalid input for echo.*text/);
    expect(await server.handle(req(10, 'tools/call', { name: 'nope' }))).toMatchObject({
      error: { code: -32602, message: 'unknown tool nope' },
    });
  });

  it('the six agent tools are the ones listed, each with an object schema', () => {
    const tools = agentTools({
      wallet: () => Promise.reject(new Error('unused')),
      settings: () => {
        throw new Error('unused');
      },
    });
    expect(tools.map((t) => t.name)).toEqual([
      'wallet_address',
      'balances',
      'send',
      'call_contract',
      'sign_message',
      'activity',
    ]);
    for (const tool of tools) expect(tool.inputSchema['type']).toBe('object');
    const send = tools.find((t) => t.name === 'send');
    expect(send?.annotations.destructiveHint).toBe(true);
    expect(JSON.stringify(send?.inputSchema)).toContain('arbitrum-sepolia');
  });
});

describe('serveStdio', () => {
  it('answers line by line on stdout only, and a ping while a tool still runs', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.on('data', (chunk: Buffer) => lines.push(...chunk.toString().split('\n')));
    const done = serveStdio(server, input, output);
    input.write(`${JSON.stringify(req(1, 'tools/call', { name: 'slow' }))}\r\n`);
    input.write(`${JSON.stringify(req(2, 'ping'))}\n\n`);
    input.write('{not json\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = lines.filter((l) => l !== '').map((l) => z.looseObject({}).parse(JSON.parse(l)));
    expect(before).toEqual([
      { jsonrpc: '2.0', id: 2, result: {} },
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } },
    ]);
    release();
    input.end();
    await done;
    expect(lines.filter((l) => l !== '').at(-1)).toContain('"text":"done"');
  });
});

describe('the nyknyc-mcp command', () => {
  it('starts without settings, speaks only JSON-RPC on stdout and names the missing variable', async () => {
    const main = fileURLToPath(new URL('./main.ts', import.meta.url));
    const child = spawn(process.execPath, [main], {
      env: { PATH: process.env['PATH'] ?? '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const exited = new Promise((resolve) => child.on('exit', resolve));
    child.stdin.write(
      `${JSON.stringify(req(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }))}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify(req(2, 'tools/call', { name: 'wallet_address', arguments: {} }))}\n`,
    );
    child.stdin.end();
    expect(await exited).toBe(0);
    const answers = stdout
      .trim()
      .split('\n')
      .map((line) => z.looseObject({ id: z.int() }).parse(JSON.parse(line)));
    expect(answers.map((a) => a.id)).toEqual([1, 2]);
    expect(answers[1]).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(answers[1])).toContain('NYKNYC_API_KEY is missing or not valid');
  });
});

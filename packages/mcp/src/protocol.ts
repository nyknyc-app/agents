// The part of the Model Context Protocol this server speaks (stdio transport, spec revisions 2024-11-05 … 2025-11-25):
// JSON-RPC 2.0 messages, one per line, UTF-8, no newline inside a message. Written by hand instead of
// `@modelcontextprotocol/sdk` (1.32.3 has 17 direct dependencies, express, cors, hono, jose, cross-spawn, eventsource,
// ajv…, for HTTP transports and OAuth this local server never runs, all next to a wallet key; CLAUDE.md "pin and
// review third-party wallet dependencies"). Every message is parsed with zod; nothing is trusted from the client.
import { z } from 'zod';

/** Newest first: the answer to `initialize` echoes the client's revision when it is one of these, else the first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export const ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

/** A line longer than this is refused (no tool input needs it; it keeps a broken client from filling memory). */
export const MAX_LINE_BYTES = 1_000_000;

const id = z.union([z.string().max(200), z.int()]);
export type RequestId = z.output<typeof id>;

export const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id,
  method: z.string().max(200),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type Request = z.output<typeof requestSchema>;

export const notificationSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string().max(200),
  params: z.record(z.string(), z.unknown()).optional(),
});

/** A client's answer to a request of ours: this server sends none, so these are dropped. */
export const responseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: id.nullable(),
});

export const initializeParams = z.looseObject({
  protocolVersion: z.string().max(40),
  clientInfo: z.looseObject({ name: z.string().max(200) }).optional(),
});

export const callToolParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  _meta: z.unknown().optional(),
});

export type Response =
  | { readonly jsonrpc: '2.0'; readonly id: RequestId | null; readonly result: object }
  | {
      readonly jsonrpc: '2.0';
      readonly id: RequestId | null;
      readonly error: { readonly code: number; readonly message: string };
    };

export function result(requestId: RequestId, value: object): Response {
  return { jsonrpc: '2.0', id: requestId, result: value };
}

export function error(requestId: RequestId | null, code: number, message: string): Response {
  return { jsonrpc: '2.0', id: requestId, error: { code, message } };
}

/** What `initialize` answers: the revision both speak (the client's when known, else our newest). */
export function negotiatedVersion(asked: string): string {
  return PROTOCOL_VERSIONS.find((version) => version === asked) ?? PROTOCOL_VERSIONS[0];
}

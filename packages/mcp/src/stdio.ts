// MCP's stdio transport: one JSON-RPC message per line on stdin, one per line on stdout, nothing else on stdout (logs
// go to stderr). Requests are handled as they arrive, so a `ping` or a balance read answers while a `send` waits for
// its transaction (tools.ts keeps sends in order). Resolves when stdin ends and every answer is written.
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { error, ERROR, MAX_LINE_BYTES } from './protocol.ts';
import type { Response } from './protocol.ts';
import type { McpServer } from './server.ts';

export async function serveStdio(
  server: McpServer,
  input: Readable,
  output: Writable,
): Promise<void> {
  const pending = new Set<Promise<void>>();
  const write = (response: Response | null) => {
    if (response !== null) output.write(`${JSON.stringify(response)}\n`);
  };
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
      write(error(null, ERROR.invalidRequest, 'message too long'));
      continue;
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      write(error(null, ERROR.parse, 'not JSON'));
      continue;
    }
    const job = server.handle(message).then(write);
    pending.add(job);
    void job.finally(() => pending.delete(job));
  }
  await Promise.all(pending);
}

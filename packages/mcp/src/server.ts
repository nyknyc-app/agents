// The MCP server's request handling, without any transport: `handle` takes one parsed JSON-RPC message and gives the
// response to write, or null (notifications, a client's responses). Methods: `initialize`, `ping`, `tools/list`,
// `tools/call`; every notification is accepted and ignored (`notifications/initialized`, `…/cancelled`: an op already
// handed to the network can't be called back). No batches (removed from MCP in 2025-06-18). No resources, prompts,
// sampling or logging capability: logs go to stderr.
import {
  callToolParams,
  error,
  ERROR,
  initializeParams,
  negotiatedVersion,
  notificationSchema,
  requestSchema,
  responseSchema,
  result,
} from './protocol.ts';
import type { Request, Response } from './protocol.ts';
import type { Tool } from './tool.ts';

export type ServerInfo = {
  readonly name: string;
  readonly title: string;
  readonly version: string;
  /** Shown to the model by most clients: what the server is for and how to use it safely. */
  readonly instructions: string;
};

export type McpServer = {
  readonly handle: (message: unknown) => Promise<Response | null>;
};

export function mcpServer(args: {
  readonly info: ServerInfo;
  readonly tools: readonly Tool[];
  readonly log: (line: string) => void;
}): McpServer {
  const byName = new Map(args.tools.map((tool) => [tool.name, tool]));

  async function request(req: Request): Promise<Response> {
    switch (req.method) {
      case 'initialize': {
        const params = initializeParams.safeParse(req.params);
        if (!params.success)
          return error(req.id, ERROR.invalidParams, 'initialize needs protocolVersion');
        const version = negotiatedVersion(params.data.protocolVersion);
        args.log(
          `MCP client ${params.data.clientInfo?.name.slice(0, 60) ?? 'unknown'} connected (protocol ${version})`,
        );
        return result(req.id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: args.info.name, title: args.info.title, version: args.info.version },
          instructions: args.info.instructions,
        });
      }
      case 'ping':
        return result(req.id, {});
      case 'tools/list':
        return result(req.id, {
          tools: args.tools.map((tool) => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { title: tool.title, ...tool.annotations },
          })),
        });
      case 'tools/call': {
        const params = callToolParams.safeParse(req.params);
        if (!params.success)
          return error(req.id, ERROR.invalidParams, 'tools/call needs a tool name');
        const tool = byName.get(params.data.name);
        if (tool === undefined)
          return error(
            req.id,
            ERROR.invalidParams,
            `unknown tool ${params.data.name.slice(0, 100)}`,
          );
        const answer = await tool.call(params.data.arguments ?? {});
        return result(req.id, {
          content: [{ type: 'text', text: answer.text }],
          isError: answer.isError,
        });
      }
      default:
        return error(req.id, ERROR.methodNotFound, `unknown method ${req.method.slice(0, 100)}`);
    }
  }

  return {
    async handle(message) {
      if (Array.isArray(message))
        return error(null, ERROR.invalidRequest, 'batches are not supported');
      const req = requestSchema.safeParse(message);
      if (req.success) {
        try {
          return await request(req.data);
        } catch {
          // Tools answer their own errors (tool.ts); this is a bug here, never details for the client.
          args.log(`internal error in ${req.data.method}`);
          return error(req.data.id, ERROR.internal, 'internal error');
        }
      }
      if (notificationSchema.safeParse(message).success) return null;
      if (responseSchema.safeParse(message).success) return null;
      return error(null, ERROR.invalidRequest, 'not a JSON-RPC 2.0 request');
    },
  };
}

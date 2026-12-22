// Public entry of @nyknyc/mcp (AG5), for tests and for embedding the server in a program; the command is src/main.ts.
// See CLAUDE.md in this package.
export { SERVER_INFO } from './info.ts';
export { mcpServer } from './server.ts';
export type { McpServer, ServerInfo } from './server.ts';
export { settingsFromEnv } from './settings.ts';
export type { Settings } from './settings.ts';
export { serveStdio } from './stdio.ts';
export { agentTools } from './tools.ts';
export type { ToolDeps } from './tools.ts';
export { walletSource } from './wallet-source.ts';

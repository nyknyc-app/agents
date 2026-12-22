// The agent's wallet, opened on the first tool call (not at start-up: a client shows a server that dies at start as
// "failed" with no reason, while a tool answer can say what to fix). A failed open is not kept, so the next call tries
// again (the owner may have fixed the API key meanwhile). A key file that doesn't exist yet is made by the SDK's
// `createWallet` (mode 0600, never overwrites), which also registers the key: adding the server to an MCP client is
// all it takes to give the agent its wallet.
import type { AgentOptions, AgentWallet } from '@nyknyc/agent';
import { createWallet, openWallet } from '@nyknyc/agent';
import { access } from 'node:fs/promises';

export type WalletSource = () => Promise<AgentWallet>;

export type Openers = {
  readonly create: typeof createWallet;
  readonly open: typeof openWallet;
  /** Whether the key file exists. */
  readonly exists: (file: string) => Promise<boolean>;
};

const realOpeners: Openers = {
  create: createWallet,
  open: openWallet,
  exists: (file) =>
    access(file).then(
      () => true,
      () => false,
    ),
};

/** `options` failing to load (a missing variable) is reported by every tool call, never at start. */
export function walletSource(
  options: () => AgentOptions,
  openers: Openers = realOpeners,
): WalletSource {
  let opened: Promise<AgentWallet> | null = null;
  async function open(): Promise<AgentWallet> {
    const agent = options();
    if ('file' in agent.key && !(await openers.exists(agent.key.file))) {
      const file = agent.key.file;
      try {
        return await openers.create({ ...agent, key: { file } });
      } catch (error) {
        if (!(await openers.exists(file))) throw error;
        const why = error instanceof Error ? error.message : 'unknown error';
        throw new Error(
          `${why} (a new agent key file was made at ${file} just now; if this agent already has its key in another file, set NYKNYC_AGENT_KEY_FILE to that file and delete the new one, else just try again)`,
          { cause: error },
        );
      }
    }
    return openers.open(agent);
  }
  return () => {
    opened ??= open().catch((error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  };
}

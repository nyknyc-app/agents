# NYKNYC agent kits

Give an AI agent or a program its own small [NYKNYC](https://nyknyc.app) wallet. The agent's key stays on your machine,
you decide how much money the wallet holds, and network fees are paid from your NYKNYC gas balance up to a daily limit
you set. You can pause the agent or take the money back at any time.

**Status: preview, testnets only** (Sepolia, Arbitrum Sepolia, Base Sepolia) with an account on
[new.nyknyc.app](https://new.nyknyc.app).

| Kit                                    | For                                                | Docs                                       |
| -------------------------------------- | -------------------------------------------------- | ------------------------------------------ |
| `@nyknyc/mcp` ([source](packages/mcp)) | Claude Code, Cursor, Claude Desktop, any MCP client | [docs/agents/mcp.md](docs/agents/mcp.md)   |
| `@nyknyc/agent` ([source](packages/agent)) | Node.js 24 or newer                            | [docs/agents/node.md](docs/agents/node.md) |
| `nyknyc` ([source](packages/python))   | Python 3.11 or newer                               | [docs/agents/python.md](docs/agents/python.md) |

Start with [the guide](docs/agents/guide.md): how agent wallets work, setup, fees, limits and safety. In these files
`%ORIGIN%` and `%AGENT_SITE%` stand for NYKNYC's sites; the published pages have them filled in.

`packages/wallet-core` is the wallet code the kits share. It is built into `@nyknyc/agent` and not published by itself.

## Build it yourself

Needs Node.js 24.19, [pnpm](https://pnpm.io) 12, [just](https://just.systems) and [uv](https://docs.astral.sh/uv/) 0.12.23.

```sh
just install check test
```

`just sdk-pack` writes the exact packages we publish to `dist/sdk/`. The build is byte-for-byte reproducible, so you can
compare its SHA-256 with the one in the publish run.

## About this repository

It is exported from NYKNYC's main repository, where the kits are developed and also tested against the real contracts.
Comments that mention `apps/…`, `spec §…` or `PLAN.md` refer to files there. A pull request is applied there first and
arrives here with the next export.

Found a security problem? Please write to support@nyknyc.app instead of opening an issue.

MIT licence, see [LICENSE](LICENSE).

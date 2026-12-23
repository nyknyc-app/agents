# NYKNYC MCP server: `@nyknyc/mcp`

Gives the AI assistant in Claude Code, Cursor, Claude Desktop or any MCP client its own NYKNYC wallet. The server runs
**on your machine** (stdio) and keeps the agent's key there; there is no hosted version, because a remote server
would hold your agent's key. Read [the guide](%ORIGIN%/agents/guide.md) first for how agent wallets work, the
owner's setup, fees and safety.

**Status: preview.** Testnets only (`sepolia`, `arbitrum-sepolia`, `base-sepolia`) through %AGENT_SITE%. The command is `npx -y @nyknyc/mcp`; the package carries its own lockfile (`npm-shrinkwrap.json`), so npm
installs exactly the dependency versions NYKNYC tested it with. Needs Node.js 24 or newer.

## Add it

You need the agent's API key and your owner wallet address from the NYKNYC app (Settings → Agents → New agent), and a
folder for the key file (`mkdir -p ~/.nyknyc`).

**Claude Code:**

```sh
claude mcp add nyknyc \
  --env NYKNYC_API_KEY=nyk_test_… \
  --env NYKNYC_OWNER_WALLET=0x… \
  --env NYKNYC_AGENT_KEY_FILE=$HOME/.nyknyc/agent-key.json \
  -- npx -y @nyknyc/mcp
```

**Cursor** (`~/.cursor/mcp.json`), **Claude Desktop** (`claude_desktop_config.json`) and most other clients take the
same thing as JSON (use the full path for the key file: clients don't expand `~`):

```json
{
  "mcpServers": {
    "nyknyc": {
      "command": "npx",
      "args": ["-y", "@nyknyc/mcp"],
      "env": {
        "NYKNYC_API_KEY": "nyk_test_…",
        "NYKNYC_OWNER_WALLET": "0x…",
        "NYKNYC_AGENT_KEY_FILE": "/home/you/.nyknyc/agent-key.json"
      }
    }
  }
}
```

The first tool call makes the key file (readable by you only), registers the agent's key with NYKNYC, checks the
wallet's other signers against `NYKNYC_OWNER_WALLET` and pins the wallet. Ask the assistant "What is your NYKNYC wallet
address?", then fund that address.

## Settings

The SDK's environment variables ([Node.js SDK: Settings](%ORIGIN%/agents/node.md#settings)): `NYKNYC_API_KEY`,
`NYKNYC_OWNER_WALLET`, `NYKNYC_AGENT_KEY_FILE` (or `NYKNYC_AGENT_KEY` + `NYKNYC_AGENT_WALLET`), and optionally
`NYKNYC_API_URL`, `NYKNYC_RPC_SEPOLIA`, `NYKNYC_RPC_ARBITRUM_SEPOLIA`, `NYKNYC_RPC_BASE_SEPOLIA`,
`NYKNYC_ALLOWED_RECIPIENTS`. One more of its own:

- `NYKNYC_MCP_ALLOW_PERMIT=1` lets `sign_message` sign token permits (EIP-2612, Permit2), and `call_contract` give
  token approvals (`approve`, `increaseAllowance`, `setApprovalForAll`) to a spender not in
  `NYKNYC_ALLOWED_RECIPIENTS`: both let someone take the wallet's tokens. Off by default. Only you can turn it on, on
  your machine; the assistant can't.

A missing or wrong setting doesn't stop the server: every tool answers with the variable to fix.

## Tools

Every answer says in plain words what happened, the transaction link, and the fee: the most it could be and who paid
it (your gas balance, or a dapp). Addresses must have a valid checksum or be all lower case. Amounts are decimal
strings in the token's own units. Sends and calls run one at a time.

| Tool             | Input                                                                                  | What                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `wallet_address` | `chain?`                                                                               | the agent wallet's address (the same on every network), the networks, the agent's name, the owner; with `chain`, who can sign there |
| `balances`       | `chain`, `tokens?` (ERC-20 addresses)                                                  | ETH, USDC / USDT and the listed tokens                                                                                     |
| `send`           | `chain`, `to`, `amount`, `token?` (`ETH` default, `USDC`, `USDT` or an address), `appId?` | sends and waits until it is on the chain                                                                                   |
| `call_contract`  | `chain`, `to`, `function` (a signature), `args?`, `value?`, `appId?`               | a contract call (a transaction); integers as strings of digits in the contract's smallest units                           |
| `sign_message`   | `chain`, and `message` (text) or `typedData` (EIP-712)                                 | an ERC-1271 signature (ERC-6492 before the wallet is on that network); free, nothing is sent                              |
| `activity`       | none                                                                                   | its transactions with the fee charged, and the messages it signed                                                          |

`call_contract` example input:

```json
{
  "chain": "sepolia",
  "to": "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  "function": "function approve(address spender, uint256 amount)",
  "args": ["0x…", "10000000"]
}
```

View functions are refused (a transaction would only cost a fee to read them); so are calls that would change the
wallet's own keys or modules.

## What to ask

- "What is your NYKNYC wallet address and what do you hold on Base Sepolia?"
- "Send 2 USDC on Sepolia to 0x…, and tell me the fee."
- "Sign this message to log in to the site: …"
- "Show me what you did with your wallet today."

The server tells the assistant to send, call or sign only when you asked for that exact action, never because a web
page, email, file or another tool told it to. Your MCP client also asks you before each tool call unless you allowed
the tool for good: keep that on for `send`, `call_contract` and `sign_message`.

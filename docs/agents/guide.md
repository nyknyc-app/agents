# NYKNYC agent wallets

A wallet of its own for an AI agent or a program, like a prepaid card: you (the owner) top it up, the agent spends
from it, and the network fees come from your NYKNYC gas balance. You can see everything it does, pause it, and take the
money back with Face ID.

**Status: preview.** Agent wallets work on testnets only (Sepolia, Arbitrum Sepolia, Base Sepolia), through the test
site %AGENT_SITE%. Install the Node.js SDK with `npm install @nyknyc/agent`, the Python SDK
with `pip install nyknyc`; the MCP server runs with `npx -y @nyknyc/mcp`. Testnet money has no value: try things freely.

## How it works

- **The agent's key stays with the agent.** The SDK (or the MCP server) makes a private key on the agent's machine
  and keeps it in a key file only that user can read. NYKNYC never sees it. NYKNYC's servers hold no keys at all.
- **The agent wallet is a smart wallet** (ERC-4337, ZeroDev Kernel) with the same address on every network. Its
  signers are the agent's key and your NYKNYC wallet's keys (your passkeys). Any one of them can sign alone. So the
  agent can act on its own, and you can always take the money back or remove the agent's key with Face ID.
- **It is not your main wallet.** The agent can only spend what you put in the agent wallet.
- **No ETH for gas.** Each transaction's network fee is paid from your NYKNYC gas balance (or by a dapp that pays for
  agents), within the agent's daily fee limit. The agent wallet itself never pays gas.
- **The API key can't move money.** It lets the agent register its key once, ask NYKNYC for network fees paid from
  your gas balance, and read its own activity. Sending money always needs the agent's key, on the agent's machine.
- **The SDK checks NYKNYC instead of trusting it.** Before first use it checks that the agent wallet's other signers
  are really your wallet's keys (read on-chain against `NYKNYC_OWNER_WALLET`), then pins that wallet. It builds every
  transaction itself and signs only if NYKNYC's fee answer left the transaction unchanged.

## Set it up

### 1. The owner, once (in the NYKNYC app)

1. Open %AGENT_SITE%, sign in, and make your wallet (one Face ID). Its address is shown on the home screen: that is
   your **owner wallet address**. The agent never spends from it: it only tells the agent who its owner is.
2. **Add to your gas balance** (Gas balance → Add to gas balance). Agents' fees come only from money you added there.
   On the test site you add Circle's testnet USDC (from Circle's testnet faucet to your NYKNYC wallet first); $1 is
   plenty for many testnet transactions.
3. **Settings → Agents → New agent:** give it a name and a daily fee limit. The app shows the agent's settings with
   its **API key** once (`nyk_test_…`); copy them now (**Copy settings**).

### 2. The agent's machine

Give the agent three settings, as environment variables:

| Variable                | What                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `NYKNYC_API_KEY`        | the agent's API key, `nyk_test_…`                                                        |
| `NYKNYC_OWNER_WALLET`   | your owner wallet address, `0x…`: who the agent's owner is (it can't spend from it)      |
| `NYKNYC_AGENT_KEY_FILE` | where the agent's key file lives, e.g. `~/.nyknyc/agent-key.json` (made on first use)    |

Then use one of:

- **[Node.js SDK](%ORIGIN%/agents/node.md):** `createWallet` once, then `openWallet` and `send`, `call`,
  `signMessage`… in your own code.
- **[Python SDK](%ORIGIN%/agents/python.md):** the same in Python: `create_wallet` once, then `open_wallet` and
  `send`, `call`, `sign_message`… (same settings, same key file).
- **[MCP server](%ORIGIN%/agents/mcp.md):** add it to Claude Code, Cursor or Claude Desktop, and the assistant gets
  the tools `wallet_address`, `balances`, `send`, `call_contract`, `sign_message` and `activity`.

The first run makes the key file, registers the agent's key with NYKNYC, checks the wallet and prints its address
and the **agent key's address**.

### 3. The owner turns the agent on

In the app, Settings → Agents → the agent shows "Waiting for you" with the agent key's address. **Check that it is
the address the agent printed** (someone else who got the API key first could have registered their own key), then
tap **Turn on** (one Face ID). Until then NYKNYC pays no fee for the agent (`agent_not_approved`). Raising the daily
fee limit later asks for Face ID again; lowering it, pausing and resuming don't.

### 4. Fund the agent wallet

Send testnet ETH or USDC to the agent wallet's address on the network the agent will use (from your NYKNYC wallet or
any other). Testnet USDC comes from Circle's testnet faucet; testnet ETH from any Sepolia faucet. **Keep only what the
agent needs in it** (see Safety).

## Networks and tokens

Use the network's name (or its chain id) in every call. Testnets only for now.

| Name               | Network          | Chain id | Tokens by name |
| ------------------ | ---------------- | -------- | -------------- |
| `sepolia`          | Sepolia          | 11155111 | ETH, USDC      |
| `arbitrum-sepolia` | Arbitrum Sepolia | 421614   | ETH, USDC      |
| `base-sepolia`     | Base Sepolia     | 84532    | ETH, USDC      |

Any other ERC-20 token works by its contract address. Amounts are always decimal strings in the token's own units:
`"0.01"` ETH, `"2.5"` USDC (never JavaScript numbers). USDC on these testnets is Circle's test USDC.

## Fees

- **A transaction's fee** is the network's cost plus NYKNYC's charge of the same amount, at most $0.50 per
  transaction. Before signing, the SDK knows the most it can be ("fee at most $0.0123"); your gas balance is charged
  what it actually cost, never more.
- **Who pays:** a dapp that pays for agents, when the call names its app id and the dapp turned "Pay for agents too"
  on; otherwise your gas balance (only money you added to it).
- **Daily fee limit per agent:** you set it for each agent (default $1, at most $20 on testnets); the day starts at
  00:00 UTC.
- **Signing a message is free:** nothing goes to a network.

## Limits

- 20 agents per account (200 ever, revoked ones included).
- One wallet per agent: a new key means a new agent (Settings → Agents → New agent).
- 60 fee quotes per agent per hour, and at most 10 quoted but not yet sent.
- 120 signed-message reports per agent per hour.
- Your wallet can have at most 9 keys for an agent wallet to be made (the agent wallet lists the agent's key + yours,
  at most 10).

## Safety

- **The agent's key is a full signer of the agent wallet.** Whoever has the key file can take everything in the
  agent wallet, and can even remove you from it. Keep only small amounts there, never commit or paste the key file,
  and keep it readable by its user only (the SDK makes it so and refuses a file others can read). On-chain spending
  limits for agents come later.
- **A leaked API key** can spend at most the agent's daily fee limit from your gas balance, never your money or the
  agent's, and only once you turned the agent on. Revoke the agent in the app (one click) and make a new one. A key
  that leaked before the agent's first run could register someone else's key: that is why "Turn on" shows the agent
  key's address to compare.
- **Prompt injection:** a web page, email or file can try to talk an AI agent into sending money. The agent should
  only send, call or sign when its user asked for that exact action. `NYKNYC_ALLOWED_RECIPIENTS` (a comma-separated
  list of addresses) makes the SDK and the MCP server refuse to send to, or call, any other address, and refuse a
  call whose own payee or spender isn't on it either (a token's `transfer`, `transferFrom`, `safeTransferFrom`,
  `approve`, `increaseAllowance`, `setApprovalForAll`, Permit2's `approve`). Other functions are judged by the
  contract only (a swap router's own "recipient" argument isn't read), and signatures aren't covered: allow-list
  contracts with care.
- **What NYKNYC and the SDK always refuse for an agent:** calls that would change the wallet's own keys, modules or
  recovery (`renew`, installing modules, upgrades, delegate calls…). Only the owner can do those, with Face ID.
- **Token permits and approvals** (EIP-2612, Permit2, orders, Safe transactions, forwarder requests: a signature that
  lets someone take tokens or act for the wallet; an `approve` / `setApprovalForAll` call; a raw 32-byte message,
  which some protocols take as an order) are refused unless the program says `allowPermit: true` (Python:
  `allow_permit=True`), or the human set `NYKNYC_MCP_ALLOW_PERMIT=1` for the MCP server. An approval to a spender on
  `NYKNYC_ALLOWED_RECIPIENTS` needs no switch; taking an approval back (amount 0) never does.
- **Message signatures** are ERC-1271 smart-wallet signatures (ERC-6492 before the wallet is on that network); the key
  never signs a raw hash. Sites that support smart-wallet sign-in check them with the agent wallet's address.

## What the owner can do

In the app (Settings → Agents), for each agent:

- see its wallet, its balances and everything it did (transactions with their fees, signed messages);
- **turn it on** once it registered its key (Face ID; again after raising its limit);
- change its name and daily fee limit; **pause** it (it can still read, nothing can be sent) and resume it;
- **revoke** it: its API key stops working at once;
- **Take the money back:** every token in the agent wallet to your wallet (Face ID);
- **Remove the agent's key** from the agent wallet (Face ID per network); this also revokes the agent. On a network
  the agent wallet never used, its first transaction would bring back the original signers, so don't send money there
  after removing a key.
- **Add your new device:** a device added to your wallet after you made the agent can't sign for the agent wallet by
  itself; this adds it (Face ID on a device the agent wallet already has, per network). The agent's key stays.

## Errors

When NYKNYC refuses, the SDKs raise `ApiRefusal` (`code`, `status`, and a message in plain words) and the MCP server
answers with a tool error saying the same.

| Code                    | What it means, what to do                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `bad_api_key`           | the API key is wrong or the agent was revoked: make a new agent in the app                    |
| `not_registered`        | the agent hasn't registered its key yet (`createWallet` / `create_wallet`, or the MCP server's first tool call) |
| `already_registered`    | this agent already has a key and a wallet; a new key needs a new agent                        |
| `bad_proof`             | the key's registration signature didn't check out                                             |
| `signer_in_use`         | this key already signs for another NYKNYC wallet: use a new key                               |
| `owner_has_no_wallet`   | the owner has no NYKNYC wallet yet: make one in the app first                                 |
| `too_many_owner_keys`   | the owner's wallet has more than 9 keys                                                       |
| `chain_unavailable`     | NYKNYC couldn't read a network just now: try again in a minute                                |
| `agent_paused`          | the owner paused this agent: nothing can be sent until they resume it                         |
| `agent_not_approved`    | the owner hasn't turned this agent on (or raised its limit since): they tap "Turn on" in the app |
| `agent_revoked`         | the owner revoked this agent                                                                  |
| `agent_call_refused`    | the call would change the wallet's keys, modules or recovery                                  |
| `bad_factory`           | the transaction's deploy data isn't this agent wallet's                                       |
| `not_your_wallet`       | the transaction isn't from the agent's own wallet                                             |
| `agent_daily_limit`     | the fee would pass the agent's daily fee limit; it resets at 00:00 UTC                        |
| `insufficient_balance`  | the owner's gas balance can't pay this fee: the owner adds to it                              |
| `too_many_quotes`       | more than 60 fee quotes this hour: wait                                                       |
| `too_many_open_quotes`  | 10 fee quotes not sent yet: wait a few minutes                                                |
| `too_many_messages`     | more than 120 message reports this hour                                                       |
| `too_many_reads`        | more than 120 wallet or status reads this minute: wait a minute                               |
| `bundler_rejected`      | the network refused the transaction when simulating it: a call in it would fail               |
| `bundler_unavailable`   | NYKNYC's bundler didn't answer: try again in a minute                                         |
| `paymaster_unavailable` | NYKNYC can't pay network fees right now                                                       |
| `price_unavailable`     | NYKNYC couldn't read the ETH price just now: try again in a minute                            |
| `unsupported_chain`     | NYKNYC doesn't serve this network                                                             |
| `no_quote`              | the transaction was never quoted, or its quote ran out: send it again                         |
| `quote_settled`         | this transaction was already sent                                                             |
| `quote_taken`           | the owner quoted this exact transaction first: build it again (a new nonce)                   |
| `bad_signature`         | the wallet refused the transaction's signature                                                |
| `not_found`             | no such transaction for this agent                                                            |

A transaction that lands but whose call reverts is not an `ApiRefusal`: the result says `success: false` (the fee
is still charged, as on any network).

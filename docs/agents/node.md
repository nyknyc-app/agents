# NYKNYC Node.js SDK: `@nyknyc/agent`

Gives your agent or program its own NYKNYC wallet from Node.js. Read [the guide](%ORIGIN%/agents/guide.md) first for
how agent wallets work, the owner's setup, fees and safety.

**Status: preview.** Testnets only (`sepolia`, `arbitrum-sepolia`, `base-sepolia`) through %AGENT_SITE%. The package
is not on npm yet; once it is: `npm install @nyknyc/agent`. Needs Node.js 24 or newer, ES modules
(`"type": "module"`).

## Settings

`optionsFromEnv()` reads these environment variables (errors name the variable, never its value):

| Variable                                                                    | Needed                    | What                                                                                       |
| --------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------ |
| `NYKNYC_API_KEY`                                                            | yes                       | the agent's API key `nyk_test_…`, from the owner's app (Settings → Agents)                 |
| `NYKNYC_OWNER_WALLET`                                                       | yes                       | the owner's NYKNYC wallet address; the SDK checks the agent wallet against it              |
| `NYKNYC_AGENT_KEY_FILE`                                                     | this or `NYKNYC_AGENT_KEY` | the agent's key file (made by `createWallet`; its folder must exist)                      |
| `NYKNYC_AGENT_KEY`                                                          | this or the file          | the agent's private key itself, `0x…` (for hosts without files)                            |
| `NYKNYC_AGENT_WALLET`                                                       | with `NYKNYC_AGENT_KEY` or a read-only key file | the agent wallet's address, once the SDK printed it (later runs then only compare it); also for a key file in a read-only directory |
| `NYKNYC_API_URL`                                                            | no                        | NYKNYC's site, default %AGENT_SITE%                                                        |
| `NYKNYC_RPC_SEPOLIA`, `NYKNYC_RPC_ARBITRUM_SEPOLIA`, `NYKNYC_RPC_BASE_SEPOLIA` | no                        | your own RPC URL per network (default: the network's public RPC)                           |
| `NYKNYC_ALLOWED_RECIPIENTS`                                                 | no                        | comma-separated addresses; `send` and `call` refuse any other, also as a call's payee or spender |

Or pass the same as an options object to `createWallet` / `openWallet`: `{ apiKey, ownerWallet, key: { file } }` (or
`key: { privateKey, wallet }`), and optionally `apiUrl`, `rpcUrls` (a `Map` of chain id → URL), `allowedRecipients`,
`log` (a function that gets each plain-words line; default stderr).

## Make the wallet (once)

```js
import { createWallet, optionsFromEnv } from '@nyknyc/agent';

const options = optionsFromEnv(); // NYKNYC_API_KEY, NYKNYC_OWNER_WALLET, NYKNYC_AGENT_KEY_FILE
const wallet = await createWallet({ ...options, key: { file: process.env.NYKNYC_AGENT_KEY_FILE } });
console.log(`Agent wallet: ${wallet.address}`); // the same address on every network: fund it here
```

`createWallet` makes a new key file (readable by its user only; it never overwrites an existing file), registers the
key with NYKNYC, checks the wallet's other signers against `NYKNYC_OWNER_WALLET` and writes the checked wallet into the
key file. The wallet goes on-chain by itself with its first transaction on each network (paid like any fee).

## Use it

```js
import { ApiRefusal, openWallet, optionsFromEnv } from '@nyknyc/agent';

const wallet = await openWallet(optionsFromEnv());

const balances = await wallet.balances({ chain: 'base-sepolia' });
// [{ symbol: 'ETH', amount: '0.05', … }, { symbol: 'USDC', amount: '12.5', … }]

try {
  const result = await wallet.send({ chain: 'base-sepolia', to: '0x…', amount: '1.5', token: 'USDC' });
  console.log(result.success, result.transactionHash);
} catch (error) {
  if (error instanceof ApiRefusal) console.error(error.code, error.message); // e.g. agent_daily_limit
  else throw error;
}
```

`openWallet` uses an existing key (it registers it on first use if `createWallet` didn't). A program that should make
the key on its first run can check whether the key file exists and call `createWallet` or `openWallet`.

## The wallet

Every network argument `chain` takes a name (`'sepolia'`, `'arbitrum-sepolia'`, `'base-sepolia'`) or a chain id.
Amounts are decimal strings in the token's own units. Each action logs one line in plain words to stderr.

| Member                                                 | What                                                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                                              | the agent wallet's address, the same on every network                                                                                                                 |
| `signerAddress`                                        | the address of the agent's key (public; not the key)                                                                                                                  |
| `ownerWallet`, `agentId`, `agentName`, `chains`        | the owner's wallet, the agent's id and name in NYKNYC, the network names                                                                                              |
| `balances({ chain, tokens? })`                         | the coin (ETH), the network's USDC (and USDT where it has one), plus any ERC-20 addresses in `tokens`: `[{ symbol, address, decimals, amount, raw }]`                 |
| `send({ chain, to, amount, token?, appId? })`          | sends ETH (default), `'USDC'`, `'USDT'` or an ERC-20 address; waits until it is on the chain (up to 2 minutes)                                                        |
| `call({ chain, to, abi, functionName, args?, value?, appId?, allowPermit? })` | a contract call (a transaction) with a viem-style ABI; `value` = ETH sent with it, decimal string; a token approval only with `allowPermit: true` (or a spender on the allow-list) |
| `signMessage({ chain, message, allowPermit? })`        | signs a text message (or `{ raw }`) as the wallet: ERC-1271, ERC-6492 before the wallet is on that network; free; exactly 32 raw bytes only with `allowPermit: true` |
| `signTypedData({ chain, typedData, allowPermit? })`    | EIP-712 typed data, same kind of signature; the domain's `chainId` must be this network; token permits only with `allowPermit: true`                                  |
| `signers({ chain })`                                   | who can sign for the wallet there, read on-chain: `[{ kind: 'agent' \| 'owner passkey' \| 'owner key', id }]`                                                         |
| `activity()`                                           | `{ items, messages }`: its transactions (network, status, transaction hash, fee charged in micro-USD) and the messages it signed, newest first                        |

`send` and `call` return `{ chainId, userOpHash, transactionHash, success, payer, maxFeeMicros }`: `success: false`
means the transaction landed but its call reverted; `payer` is `'owner'` (the owner's gas balance) or `'dapp'`;
`maxFeeMicros` is the most the fee could be, in millionths of a dollar (the charge is what it really cost). Send one
transaction at a time from one wallet (await each): two at once can race for the same nonce.

`appId` names a dapp that pays agents' fees (its owner turned "Pay for agents too" on); without it the owner pays.

## Examples

Approve a contract to spend 10 USDC (USDC has 6 decimals, so 10 USDC = `10000000n`). An approval lets that contract
take the tokens, so it needs `allowPermit: true` (or the spender in `NYKNYC_ALLOWED_RECIPIENTS`):

```js
import { erc20Abi } from 'viem';

await wallet.call({
  chain: 'sepolia',
  to: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', // USDC on Sepolia
  abi: erc20Abi,
  functionName: 'approve',
  args: ['0xSpender…', 10_000_000n],
  allowPermit: true,
});
```

Sign in to a site that checks smart-wallet signatures (ERC-1271 / ERC-6492), e.g. Sign-In with Ethereum:

```js
const signature = await wallet.signMessage({ chain: 'sepolia', message: siweMessageText });
// the site verifies it against wallet.address
```

Sign EIP-712 typed data:

```js
const signature = await wallet.signTypedData({
  chain: 'sepolia',
  typedData: {
    domain: { name: 'Example', version: '1', chainId: 11155111, verifyingContract: '0x…' },
    types: { Mail: [{ name: 'contents', type: 'string' }] },
    primaryType: 'Mail',
    message: { contents: 'Hello' },
  },
});
```

## Errors

- `ApiRefusal` (`code`, `status`, `message` in plain words): NYKNYC said no; the [guide](%ORIGIN%/agents/guide.md#errors)
  lists every code.
- `Error` with `refused: …`: the SDK refused before asking NYKNYC (a call that would change the wallet's keys or
  modules, a recipient outside `NYKNYC_ALLOWED_RECIPIENTS`, a permit without `allowPermit`).
- `Error` `unknown network …`: use one of the testnet names above (mainnets aren't served yet).
- `Error` `sent, but not on <network> after 120 s yet`: check `activity()` before sending again.
- Settings errors name the variable to fix.

## Rules the SDK keeps

- The key never leaves the process: no log line, error, URL or request carries it (nor the API key). The wallet object
  holds no key.
- The key signs only what the SDK computed itself (transaction hashes, ERC-1271 message hashes); it never signs a raw
  hash a caller hands it.
- Every transaction is built locally; NYKNYC only adds the gas and paymaster fields, and the SDK signs only if the
  hash it computed matches NYKNYC's.
- Before first use it checks the wallet's other signers are the owner's keys, then pins the wallet in the key file.

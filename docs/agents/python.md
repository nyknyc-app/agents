# NYKNYC Python SDK: `nyknyc`

Gives your agent or program its own NYKNYC wallet from Python. Read [the guide](%ORIGIN%/agents/guide.md) first for
how agent wallets work, the owner's setup, fees and safety. It does the same as the [Node.js SDK](%ORIGIN%/agents/node.md),
with the same settings and the same key file.

**Status: preview.** Testnets only (`sepolia`, `arbitrum-sepolia`, `base-sepolia`) through %AGENT_SITE%. The package
is not on PyPI yet; once it is: `pip install nyknyc`. Needs Python 3.11 or newer. Two dependencies, pinned with hashes:
`cryptography` (the key signs inside OpenSSL) and `pycryptodome` (keccak). Plain synchronous calls, no asyncio.

## Settings

`options_from_env()` reads these environment variables (errors name the variable, never its value):

| Variable                                                                       | Needed                     | What                                                                                  |
| ------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------- |
| `NYKNYC_API_KEY`                                                               | yes                        | the agent's API key `nyk_test_…`, from the owner's app (Settings → Agents)            |
| `NYKNYC_OWNER_WALLET`                                                          | yes                        | the owner's NYKNYC wallet address; the SDK checks the agent wallet against it         |
| `NYKNYC_AGENT_KEY_FILE`                                                        | this or `NYKNYC_AGENT_KEY` | the agent's key file (made by `create_wallet`; its folder must exist)                 |
| `NYKNYC_AGENT_KEY`                                                             | this or the file           | the agent's private key itself, `0x…` (for hosts without files)                       |
| `NYKNYC_AGENT_WALLET`                                                          | with `NYKNYC_AGENT_KEY` or a read-only key file | the agent wallet's address, once the SDK printed it (later runs then only compare it); also for a key file in a read-only directory |
| `NYKNYC_API_URL`                                                               | no                         | NYKNYC's site, default %AGENT_SITE%                                                   |
| `NYKNYC_RPC_SEPOLIA`, `NYKNYC_RPC_ARBITRUM_SEPOLIA`, `NYKNYC_RPC_BASE_SEPOLIA` | no                         | your own RPC URL per network (default: the network's public RPC)                      |
| `NYKNYC_ALLOWED_RECIPIENTS`                                                    | no                         | comma-separated addresses; `send` and `call` refuse any other, also as a call's payee or spender |

Or build the options yourself: `AgentOptions(api_key=…, owner_wallet=…, key=KeyFile(path))` (or
`key=KeyEnv(private_key, wallet)`), and optionally `api_url`, `rpc_urls` (a dict of chain id → URL),
`allowed_recipients`, `log` (a function that gets each plain-words line; default stderr).

## Make the wallet (once)

```python
from nyknyc import create_wallet, options_from_env

wallet = create_wallet(options_from_env())  # NYKNYC_API_KEY, NYKNYC_OWNER_WALLET, NYKNYC_AGENT_KEY_FILE
print(f'Agent wallet: {wallet.address}')  # the same address on every network: fund it here
```

`create_wallet` makes a new key file (readable by its user only; it never overwrites an existing file), registers the
key with NYKNYC, checks the wallet's other signers against `NYKNYC_OWNER_WALLET` and writes the checked wallet into the
key file. The wallet goes on-chain by itself with its first transaction on each network (paid like any fee). The key
file is the Node.js SDK's format: either SDK (and the MCP server) can open it.

## Use it

```python
from nyknyc import ApiRefusal, open_wallet, options_from_env

wallet = open_wallet(options_from_env())

for balance in wallet.balances(chain='base-sepolia'):
    print(balance.symbol, balance.amount)  # ETH 0.05, USDC 12.5

try:
    result = wallet.send(chain='base-sepolia', to='0x…', amount='1.5', token='USDC')
    print(result.success, result.transaction_hash)
except ApiRefusal as refusal:
    print(refusal.code, refusal)  # e.g. agent_daily_limit, and what to do in plain words
```

`open_wallet` uses an existing key (it registers it on first use if `create_wallet` didn't). A program that should make
the key on its first run can check whether the key file exists and call `create_wallet` or `open_wallet`.

## The wallet

Every method takes keyword arguments only. `chain` is a name (`'sepolia'`, `'arbitrum-sepolia'`, `'base-sepolia'`) or
a chain id. Amounts are decimal strings in the token's own units, never floats. Each action logs one line in plain
words to stderr.

| Member                                                                  | What                                                                                                                                         |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `address`                                                               | the agent wallet's address, the same on every network                                                                                        |
| `signer_address`                                                        | the address of the agent's key (public; not the key)                                                                                         |
| `owner_wallet`, `agent_id`, `agent_name`, `chains`                      | the owner's wallet, the agent's id and name in NYKNYC, the network names                                                                     |
| `balances(chain, tokens=())`                                            | the coin (ETH), the network's USDC, plus any ERC-20 addresses in `tokens`: a list of `Balance(address, symbol, decimals, amount, raw)`      |
| `send(chain, to, amount, token=None, app_id=None)`                      | sends ETH (default), `'USDC'` or an ERC-20 address; waits until it is on the chain (up to 2 minutes)                                         |
| `call(chain, to, abi, function_name, args=(), value=None, app_id=None, allow_permit=False)` | a contract call (a transaction); `abi` is a JSON ABI (a list) or one signature like `'function approve(address spender, uint256 amount)'`; a token approval only with `allow_permit=True` (or a spender on the allow-list) |
| `sign_message(chain, message, allow_permit=False)`                      | signs a `str` (text) or `bytes` as the wallet: ERC-1271, ERC-6492 before the wallet is on that network; free; exactly 32 bytes only with `allow_permit=True` |
| `sign_typed_data(chain, typed_data, allow_permit=False)`                | EIP-712 typed data (a dict like viem's), same kind of signature; the domain's `chainId` must be this network; token permits only when asked |
| `signers(chain)`                                                        | who can sign for the wallet there, read on-chain: a list of `Signer(kind, id)`, `kind` = `'agent'`, `'owner passkey'` or `'owner key'`      |
| `activity()`                                                            | `{'items': [...], 'messages': [...]}`: its transactions (network, status, transaction hash, fee charged in micro-USD) and signed messages    |

`send` and `call` return an `OpResult(chain_id, user_op_hash, transaction_hash, success, payer, max_fee_micros)`:
`success=False` means the transaction landed but its call reverted; `payer` is `'owner'` (the owner's gas balance) or
`'dapp'`; `max_fee_micros` is the most the fee could be, in millionths of a dollar (the charge is what it really cost).
Send one transaction at a time from one wallet: two at once can race for the same nonce.

Contract arguments: an `int` (or a decimal string) for numbers, address strings, `bytes` or `0x…` hex for bytes, a
list for arrays, and a list or a dict by field name for structs. A mixed-case address must have a correct checksum.

`app_id` names a dapp that pays agents' fees (its owner turned "Pay for agents too" on); without it the owner pays.

## Examples

Approve a contract to spend 10 USDC (USDC has 6 decimals, so 10 USDC = `10_000_000`). An approval lets that contract
take the tokens, so it needs `allow_permit=True` (or the spender in `NYKNYC_ALLOWED_RECIPIENTS`):

```python
wallet.call(
    chain='sepolia',
    to='0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',  # USDC on Sepolia
    abi='function approve(address spender, uint256 amount)',
    function_name='approve',
    args=['0xSpender…', 10_000_000],
    allow_permit=True,
)
```

Sign in to a site that checks smart-wallet signatures (ERC-1271 / ERC-6492), e.g. Sign-In with Ethereum:

```python
signature = wallet.sign_message(chain='sepolia', message=siwe_message_text)
# the site verifies it against wallet.address
```

Sign EIP-712 typed data:

```python
signature = wallet.sign_typed_data(
    chain='sepolia',
    typed_data={
        'domain': {'name': 'Example', 'version': '1', 'chainId': 11155111, 'verifyingContract': '0x…'},
        'types': {'Mail': [{'name': 'contents', 'type': 'string'}]},
        'primaryType': 'Mail',
        'message': {'contents': 'Hello'},
    },
)
```

## Errors

- `ApiRefusal` (`code`, `status`, the message in plain words): NYKNYC said no; the
  [guide](%ORIGIN%/agents/guide.md#errors) lists every code.
- `ValueError` starting `refused: …`: the SDK refused before asking NYKNYC (a call that would change the wallet's keys
  or modules, a recipient outside `NYKNYC_ALLOWED_RECIPIENTS`, a permit without `allow_permit=True`).
- `ValueError` `unknown network …`: use one of the testnet names above (mainnets aren't served yet).
- `TimeoutError` `sent, but not on <network> after 120 s yet`: check `activity()` before sending again.
- `ConnectionError`: NYKNYC or a network's RPC didn't answer; it names which, never the URL.
- Settings errors name the variable to fix.

## Rules the SDK keeps

- The key never leaves the process: no log line, error, URL or request carries it (nor the API key). The wallet object
  holds no key and can't be pickled.
- The key signs only what the SDK computed itself (transaction hashes, ERC-1271 message hashes); it never signs a raw
  hash a caller hands it.
- Every transaction is built locally; NYKNYC only adds the gas and paymaster fields, and the SDK signs only if the
  hash it computed matches NYKNYC's.
- Before first use it checks the wallet's other signers are the owner's keys, then pins the wallet in the key file.

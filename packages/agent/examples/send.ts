// Send from the agent's wallet; the network fee comes from the owner's NYKNYC gas balance:
//   NYKNYC_API_KEY=… NYKNYC_OWNER_WALLET=0x… NYKNYC_AGENT_KEY_FILE=./agent.key.json \
//     node examples/send.ts base-sepolia 0xRecipient 1.5 USDC
import { ApiRefusal, openWallet, optionsFromEnv } from '@nyknyc/agent';

const [chain = 'sepolia', to, amount, token] = process.argv.slice(2);
if (to === undefined || amount === undefined)
  throw new Error(
    'usage: node examples/send.ts <network> <to> <amount> [ETH|USDC|USDT|token address]',
  );
const wallet = await openWallet(optionsFromEnv());
for (const balance of await wallet.balances({ chain }))
  console.warn(`${balance.symbol}: ${balance.amount}`);
try {
  const result = await wallet.send({ chain, to, amount, token });
  console.warn(`${result.success ? 'Sent' : 'Failed'}: transaction ${result.transactionHash}`);
} catch (error) {
  // ApiRefusal: NYKNYC said no (paused, daily fee limit, owner balance…); the message says what to do.
  if (error instanceof ApiRefusal) console.error(`NYKNYC refused: ${error.message}`);
  else throw error;
}

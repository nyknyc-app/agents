// Make the agent's key and wallet once:
//   NYKNYC_API_KEY=nyk_test_… NYKNYC_OWNER_WALLET=0x… NYKNYC_AGENT_KEY_FILE=./agent.key.json \
//     node examples/create-wallet.ts
// The key file is written with mode 0600 and never overwritten. Then send testnet ETH or USDC to the printed address.
import { createWallet, optionsFromEnv } from '@nyknyc/agent';

const options = optionsFromEnv();
if (!('file' in options.key))
  throw new Error('set NYKNYC_AGENT_KEY_FILE: createWallet makes that file');
const wallet = await createWallet({ ...options, key: options.key });
console.warn(`Agent wallet: ${wallet.address} (the same on ${wallet.chains.join(', ')})`);
console.warn(`Signers on Sepolia: ${JSON.stringify(await wallet.signers({ chain: 'sepolia' }))}`);

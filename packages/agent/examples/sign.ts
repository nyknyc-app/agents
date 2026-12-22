// Sign in to a site that checks ERC-1271 / ERC-6492 signatures (e.g. Sign-In with Ethereum for smart wallets):
//   NYKNYC_API_KEY=… NYKNYC_OWNER_WALLET=0x… NYKNYC_AGENT_KEY_FILE=./agent.key.json node examples/sign.ts "message"
import { openWallet, optionsFromEnv } from '@nyknyc/agent';

const message = process.argv[2] ?? 'Hello from my agent';
const wallet = await openWallet(optionsFromEnv());
const signature = await wallet.signMessage({ chain: 'sepolia', message });
console.warn(`${wallet.address} signed: ${signature}`);

// The API's error codes for an agent (spec §14.3 "Endpoints") in plain words: what an agent, its developer or an AI
// assistant reading the error needs to do next. Unknown codes keep their code.

const TEXT: Readonly<Record<string, string>> = {
  bad_api_key:
    'NYKNYC refused the API key: it is wrong, or the owner revoked this agent. Make a new agent in the NYKNYC app.',
  not_registered: "this agent hasn't registered its key yet (createWallet does that)",
  already_registered:
    'this agent already has a key and a wallet; one wallet per agent: make a new agent in the NYKNYC app for a new key',
  bad_proof: "the key's registration signature didn't check out",
  signer_in_use: 'this key is already a signer of another NYKNYC wallet; use a new key',
  owner_has_no_wallet: 'the owner has no NYKNYC wallet yet: open the NYKNYC app and make one first',
  too_many_owner_keys: "the owner's wallet has too many keys for an agent wallet (at most 9)",
  chain_unavailable: "NYKNYC couldn't read a network just now; try again in a minute",
  agent_paused:
    'the owner paused this agent in the NYKNYC app: nothing can be sent until they resume it',
  agent_not_approved:
    "the owner hasn't turned this agent on yet: in the NYKNYC app, Settings → Agents → this agent → Turn on, with one Face ID (again after raising its daily limit); the app shows this agent's key address to compare",
  agent_revoked: 'the owner revoked this agent in the NYKNYC app',
  agent_call_refused:
    "NYKNYC refuses this call for an agent: it would change the wallet's keys, modules or recovery",
  bad_factory: "the op's deploy data isn't this agent wallet's",
  not_your_wallet: "this op isn't from the agent's own wallet",
  agent_daily_limit:
    "the network fee would pass this agent's daily fee limit (the owner sets it in the NYKNYC app); it resets at 00:00 UTC",
  insufficient_balance:
    "the owner's NYKNYC gas balance can't pay this network fee (agents use the paid balance only, never welcome credit)",
  too_many_quotes: 'too many fee quotes this hour (60 per agent); wait and try again',
  too_many_open_quotes: 'too many unsent fee quotes (10 per agent); wait a few minutes',
  too_many_messages: 'too many message reports this hour (120 per agent)',
  bundler_rejected: 'the network refused this op when simulating it (a call in it would fail)',
  bundler_unavailable: "NYKNYC's bundler didn't answer; try again in a minute",
  paymaster_unavailable: "NYKNYC can't pay network fees on this deployment right now",
  price_unavailable: "NYKNYC couldn't read the ETH price just now; try again in a minute",
  unsupported_chain: "NYKNYC doesn't serve this network",
  no_quote: 'this op was never quoted, or its quote ran out; quote it again',
  quote_settled: 'this op was already sent',
  too_many_reads: 'too many wallet or status reads this minute (120 per agent); wait a minute',
  quote_taken: 'this exact op was already quoted for the owner; build it again (a new nonce)',
  bad_signature: "the wallet refused this op's signature",
  not_found: 'no such op for this agent',
};

/** Every code with plain words; docs/agents/guide.md's error table lists exactly these (docs.test.ts). */
export const REFUSAL_CODES: readonly string[] = Object.keys(TEXT);

export function refusalText(code: string, status: number): string {
  const text = TEXT[code];
  if (text !== undefined) return `${text} (${code})`;
  return `the NYKNYC API refused (${String(status)} ${code})`;
}

// What a contract call does with money, read from its own bytes (AG9 S10): the name a caller gives a function is
// only a label, and another function can share a known selector (a "foo" whose selector is `transfer`'s). Used in the
// SDK's log line and the MCP server's answer, next to the name.
import { callMoney } from '@nyknyc/wallet-core';
import type { Call } from '@nyknyc/wallet-core';

/** " (its bytes: pays 0x…)", " (its bytes: lets 0x… take tokens)", " (its bytes: takes an approval back from 0x…)" or "". */
export function callEffect(call: Call): string {
  const money = callMoney(call);
  if (money.kind === 'pays') return ` (its bytes: pays ${money.to})`;
  if (money.kind === 'approves')
    return money.gives
      ? ` (its bytes: lets ${money.spender} take the wallet's tokens)`
      : ` (its bytes: takes an approval back from ${money.spender})`;
  return '';
}

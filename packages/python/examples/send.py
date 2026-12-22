"""Send testnet USDC from the agent's wallet: python examples/send.py 0xRecipient 1.5

Settings from the environment (NYKNYC_API_KEY, NYKNYC_OWNER_WALLET, NYKNYC_AGENT_KEY_FILE, …). The network fee is
paid from the owner's NYKNYC gas balance; the wallet needs only the USDC.
"""

from __future__ import annotations

import sys

from nyknyc import ApiRefusal, open_wallet, options_from_env


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit('usage: send.py <recipient> <amount of USDC>')
    wallet = open_wallet(options_from_env())
    try:
        result = wallet.send(chain='base-sepolia', to=sys.argv[1], amount=sys.argv[2], token='USDC')
    except ApiRefusal as refusal:
        sys.exit(f'NYKNYC said no: {refusal}')
    print('done' if result.success else 'included, but the transfer failed', result.transaction_hash)


if __name__ == '__main__':
    main()

"""Make the agent's key file and wallet once: python examples/create_wallet.py ./agent-key.json

Needs NYKNYC_API_KEY and NYKNYC_OWNER_WALLET (from the owner's NYKNYC app). Prints the wallet's address: send it
testnet ETH or USDC there. The key file is the wallet's key: keep it secret, back it up, never commit it.
"""

from __future__ import annotations

import dataclasses
import os
import sys

from nyknyc import AgentOptions, KeyFile, create_wallet


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit('usage: create_wallet.py <key file to make>')
    options = AgentOptions(
        api_key=os.environ['NYKNYC_API_KEY'],
        owner_wallet=os.environ['NYKNYC_OWNER_WALLET'],
        key=KeyFile(sys.argv[1]),
    )
    if 'NYKNYC_API_URL' in os.environ:
        options = dataclasses.replace(options, api_url=os.environ['NYKNYC_API_URL'])
    wallet = create_wallet(options)
    print(wallet.address)


if __name__ == '__main__':
    main()

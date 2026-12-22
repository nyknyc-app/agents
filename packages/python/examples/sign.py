"""Sign in to a site with the agent's wallet: python examples/sign.py "Sign in to example.com"

The signature is ERC-1271 (ERC-6492 before the wallet's first transaction on that network): the site checks it
against the wallet's address, not the key's.
"""

from __future__ import annotations

import sys

from nyknyc import open_wallet, options_from_env


def main() -> None:
    wallet = open_wallet(options_from_env())
    print(wallet.address)
    print(wallet.sign_message(chain='sepolia', message=' '.join(sys.argv[1:]) or 'hello'))


if __name__ == '__main__':
    main()

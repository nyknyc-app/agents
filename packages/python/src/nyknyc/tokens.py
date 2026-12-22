"""Tokens and amounts for `send` and `balances`. Amounts are decimal strings in the token's own units ("0.01" ETH,
"2.5" USDC), never floats. Stablecoins come from chains.py by symbol; any other ERC-20 is named by address and its
decimals are read on-chain (its symbol is untrusted text: cut and cleaned).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from . import abi
from .chains import AgentChain
from .hexbytes import address, is_address, same_address
from .kernel import Call
from .rpc import Chain

_AMOUNT = re.compile(r'^[0-9]{1,40}(\.[0-9]{1,40})?$')
_TRANSFER = abi.function_selector('transfer', [abi.parse_type('address'), abi.parse_type('uint256')])


@dataclass(frozen=True)
class Token:
    #: None = the network's own coin (ETH)
    address: str | None
    symbol: str
    decimals: int


@dataclass(frozen=True)
class Balance:
    address: str | None
    symbol: str
    decimals: int
    #: decimal string in the token's units
    amount: str
    raw: int


def native_token(chain: AgentChain) -> Token:
    return Token(None, chain.native_symbol, chain.native_decimals)


def _stablecoins(chain: AgentChain) -> list[Token]:
    return [Token(c.address, c.symbol, c.decimals) for c in chain.stablecoins]


def _clean_symbol(symbol: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9.$_-]', '', symbol)[:12]
    return cleaned or '?'


def resolve_token(chain: AgentChain, reader: Chain, token: str | None) -> Token:
    """None / the coin's symbol, "USDC" (chains.py), or an ERC-20 address."""
    native = native_token(chain)
    if token is None or token.upper() == native.symbol.upper():
        return native
    for coin in _stablecoins(chain):
        if coin.symbol == token.upper() or (is_address(token) and coin.address == address(token)):
            return coin
    if not is_address(token):
        known = ', '.join(c.symbol for c in _stablecoins(chain))
        raise ValueError(f'unknown token {token[:40]}: use {native.symbol}, {known} or a token contract address')
    contract = address(token)
    try:
        (decimals,) = reader.call_decoded(contract, 'function decimals()', [], ['uint8'], 'latest')
        (symbol,) = reader.call_decoded(contract, 'function symbol()', [], ['string'], 'latest')
    except (ValueError, ConnectionError):
        raise ValueError(f"{contract} doesn't answer like an ERC-20 token") from None
    assert isinstance(decimals, int) and isinstance(symbol, str)
    return Token(contract, _clean_symbol(symbol), decimals)


def parse_amount(amount: str, token: Token) -> int:
    if not isinstance(amount, str):
        raise ValueError('an amount is a decimal string like "0.01" (never a float)')
    trimmed = amount.strip()
    if _AMOUNT.fullmatch(trimmed) is None:
        raise ValueError(f'amount "{amount[:40]}" is not a decimal number like 0.01')
    whole, _, fraction = trimmed.partition('.')
    if len(fraction) > token.decimals:
        raise ValueError(f'{token.symbol} has {token.decimals} decimals; "{amount}" has more')
    scale: int = 10**token.decimals
    raw = int(whole) * scale + int((fraction or '0').ljust(token.decimals, '0') or '0')
    if raw == 0:
        raise ValueError('the amount must be more than 0')
    return raw


def format_amount(raw: int, token: Token) -> str:
    """Like viem's formatUnits: no trailing zeros, "0" for nothing."""
    sign = '-' if raw < 0 else ''
    scale: int = 10**token.decimals
    whole, fraction = divmod(abs(raw), scale)
    text = str(fraction).rjust(token.decimals, '0').rstrip('0') if token.decimals else ''
    return f'{sign}{whole}' + (f'.{text}' if text else '')


def transfer_call(token: Token, to: str, raw: int) -> Call:
    if token.address is None:
        return Call(to, raw, b'')
    return Call(
        token.address, 0, _TRANSFER + abi.encode([abi.parse_type('address'), abi.parse_type('uint256')], [to, raw])
    )


def read_balances(chain: AgentChain, reader: Chain, wallet: str, extra: list[Token] | None = None) -> list[Balance]:
    """The coin, the network's stablecoins and `extra` tokens, read at one block."""
    block = reader.block_number()
    balances = []
    seen: list[str] = []
    for token in [native_token(chain), *_stablecoins(chain), *(extra or [])]:
        if token.address is not None:
            if any(same_address(token.address, s) for s in seen):
                continue
            seen.append(token.address)
        if token.address is None:
            raw = reader.balance(wallet, block)
        else:
            (value,) = reader.call_decoded(token.address, 'function balanceOf(address)', [wallet], ['uint256'], block)
            assert isinstance(value, int)
            raw = value
        balances.append(Balance(token.address, token.symbol, token.decimals, format_amount(raw, token), raw))
    return balances

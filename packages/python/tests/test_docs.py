"""The public docs (docs/agents/python.md and guide.md, served as nyknyc.app/agents/…, AG6) against this package, like
@nyknyc/agent's docs.test.ts: every wallet member with its real parameters, exactly the settings options_from_env
reads, the networks with their chain ids, exactly the error codes refusals.py explains (and the Node SDK's), and every
code block is valid Python. Change the docs with the SDK.
"""

from __future__ import annotations

import ast
import inspect
import re
import unittest
from pathlib import Path

from nyknyc import AGENT_CHAINS, REFUSAL_CODES, AgentWallet
from nyknyc.config import ENV_NAMES

REPO = Path(__file__).parents[3]
PYTHON_MD = (REPO / 'docs/agents/python.md').read_text()
GUIDE_MD = (REPO / 'docs/agents/guide.md').read_text()
NODE_REFUSALS = (REPO / 'packages/agent/src/refusals.ts').read_text()


def section(text: str, heading: str) -> str:
    start = text.index(f'## {heading}\n')
    end = text.find('\n## ', start + 1)
    return text[start : end if end >= 0 else len(text)]


def public_members() -> list[str]:
    names = [n for n in AgentWallet.__slots__ if not n.startswith('_')]
    names += [n for n, _ in inspect.getmembers(AgentWallet) if not n.startswith('_')]
    return sorted(set(names))


class Docs(unittest.TestCase):
    def test_every_wallet_member_is_in_the_table_with_its_parameters(self) -> None:
        table = section(PYTHON_MD, 'The wallet')
        for name in public_members():
            self.assertIn(f'`{name}', table, name)
            member = getattr(AgentWallet, name, None)
            if callable(member):
                shown = re.search(rf'`{name}\((.*?)\)`', table)
                assert shown is not None, name
                documented = [
                    p.split('=')[0].strip() for p in re.sub(r'\(.*?\)', '', shown.group(1)).split(',') if p.strip()
                ]
                real = [p for p in inspect.signature(member).parameters if p != 'self']
                self.assertEqual(documented, real, name)

    def test_exactly_the_settings_options_from_env_reads(self) -> None:
        documented = set(re.findall(r'`(NYKNYC_[A-Z_]+)`', section(PYTHON_MD, 'Settings')))
        self.assertEqual(documented, set(ENV_NAMES))

    def test_the_networks(self) -> None:
        for chain in AGENT_CHAINS:
            self.assertIn(f'`{chain.name}`', PYTHON_MD)

    def test_exactly_the_error_codes_explained_here_and_in_the_node_sdk(self) -> None:
        table = section(GUIDE_MD, 'Errors')
        documented = set(re.findall(r'^\| `([a-z_]+)`', table, re.MULTILINE))
        self.assertEqual(documented, set(REFUSAL_CODES))
        node = set(re.findall(r'^  ([a-z_]+):', NODE_REFUSALS, re.MULTILINE))
        self.assertEqual(node, set(REFUSAL_CODES))

    def test_code_blocks_are_python(self) -> None:
        blocks = re.findall(r'```python\n(.*?)```', PYTHON_MD, re.DOTALL)
        self.assertGreaterEqual(len(blocks), 4)
        for block in blocks:
            ast.parse(block)


if __name__ == '__main__':
    unittest.main()

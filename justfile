# NYKNYC agent kits. `just` lists the commands. CI runs `just install check test`.

# list commands
default:
    @just --list

# install dependencies exactly as locked (no install scripts run; see pnpm-workspace.yaml)
install:
    pnpm install --frozen-lockfile
    cd packages/python && uv sync --frozen

# everything that must pass before a commit
check: format-check lint typecheck python-check sdk-pack

# all tests: TypeScript (vitest) and Python (unittest)
test: ts-test python-test

# packages/mcp/npm-shrinkwrap.json: the MCP command's whole dependency tree, pinned to pnpm-lock.yaml's versions
# (network: npm read); `just sdk-pack` says when it is stale
mcp-shrinkwrap:
    node scripts/mcp-shrinkwrap.ts

format:
    pnpm exec prettier --write .

format-check:
    pnpm exec prettier --check .

lint:
    NODE_OPTIONS=--max-old-space-size=6144 pnpm exec eslint --max-warnings 0 .

typecheck:
    pnpm exec tsc -p .
    pnpm -r typecheck

ts-test:
    pnpm -r test

# the lock matches pyproject.toml, format, lint, strict mypy, and requirements.txt = the lock (wheels only, hashes)
python-check:
    cd packages/python && uv lock --check --quiet
    cd packages/python && uv sync --frozen --quiet
    cd packages/python && uv run --frozen ruff format --check --quiet
    cd packages/python && uv run --frozen ruff check --quiet
    cd packages/python && uv run --frozen mypy
    cd packages/python && uv export --frozen --no-dev --no-header --format requirements-txt --quiet | diff - requirements.txt

python-test:
    cd packages/python && PYTHONPATH=src:tests uv run --frozen python -m unittest discover -s tests

# the npm and PyPI packages built exactly as they are published, into dist/sdk/, and checked (byte-for-byte reproducible)
sdk-pack:
    node scripts/sdk-pack.ts

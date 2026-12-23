// `just sdk-pack` (AG10b, agents-plan.md; V14i): builds the npm and PyPI packages exactly as they would be published, on
// this PC only, into dist/sdk/ (git-ignored), and checks them (scripts/sdk-pack-rules.ts). Publishing is never done
// here: the SDKs go through the hand-run publish.yml of github.com/nyknyc-app/agents (scripts/agents-repo/) and the
// owner's yes (docs/ag10b/README.md); the connector is published by the owner at launch (docs/v14h C1), never by publish.yml.
//
// - `@nyknyc/agent`: packages/agent/src built to .js + .d.ts (tsc, `.ts` imports rewritten to `.js`), with
//   wallet-core's library built the same way and copied into dist/wallet-core/ (wallet-core is never published: the
//   SDK's imports of `@nyknyc/wallet-core` are rewritten to that copy).
// - `@nyknyc/mcp`: packages/mcp/src built the same way; depends on `@nyknyc/agent` at the same version, exactly.
// - `nyknyc` (Python): a wheel built by uv's own build backend (`uv_build`, pinned to the uv the repo pins), from a
//   staged copy of packages/python with only the module, the licence and the README.
// - `@nyknyc/wagmi-connector` (V14i, PLAN N27.3): packages/connector/src built the same way (never test-support/),
//   its README = packages/connector/README.md (for partners); runtime dependency zod only (exact), `@wagmi/core` and
//   `viem` as peer ranges whose lower ends `just connector-packed-e2e` installs and checks; a browser package: no
//   Node built-ins, no `engines`. Its own version (0.2.x continues v1's 0.1.x on npm) and its own repository (v1's).
//
// The SDKs' README is its page of the agent docs (docs/agents/) as it reads once published (AG10c,
// scripts/agent-docs-published.ts), its links to the docs on `DOCS_ORIGIN`. `@nyknyc/mcp` carries
// packages/mcp/npm-shrinkwrap.json (scripts/mcp-shrinkwrap.ts) with the built `@nyknyc/agent`'s integrity. The generated
// package.json has no `private` and exact dependency versions; the workspace package.json files keep `private: true`
// so a stray `pnpm publish -r` can't publish the workspace's .ts sources.
//
// Run: `node scripts/sdk-pack.ts` (no network). Prints the three files; exits 1 on any problem.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { DEFAULT_API_URL } from '../packages/agent/src/agent.ts';
import { agentDocsAt } from './agent-docs-published.ts';
import {
  importProblems,
  npmFileProblems,
  peerRangeProblems,
  pnpmLocked,
  shrinkwrapProblems,
  versionProblems,
  withSiblingIntegrity,
  wheelFileProblems,
  wheelMetadataProblems,
} from './sdk-pack-rules.ts';

/**
 * Where the published code's source lives: npm's trusted publishing needs package.json's `repository.url` to be
 * exactly the GitHub repository whose workflow publishes. That repository is an export of this one
 * (scripts/export-agents-repo.ts), without the connector: this script runs in both.
 */
export const SOURCE_REPO = 'https://github.com/nyknyc-app/agents';
/** The connector's repository on npm since v1 0.1.x (public; v2's source is not in it yet: docs/v14i/README.md). */
export const CONNECTOR_REPO = 'https://github.com/nyknyc-app/wagmi-connector';
const HOMEPAGE = 'https://nyknyc.app';
/**
 * Where the READMEs link to the agent docs (AG10c): the testnet homepage new-home.nyknyc.app serves them since VR1;
 * nyknyc.app/agents/ answers 404 until the homepage switch (docs/v14h D). A README is frozen at publish, so this
 * testnet preview points at the testnet homepage; a version after the switch can point at nyknyc.app.
 */
export const DOCS_ORIGIN = 'https://new-home.nyknyc.app';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'dist', 'sdk');
const BUILD = join(OUT, 'build');
const STAGE = join(OUT, 'stage');
const TSC = join(ROOT, 'node_modules', '.bin', 'tsc');
const problems: string[] = [];

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function readObject(file: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${file}: not an object`);
  return Object.fromEntries(Object.entries(value));
}

function stringField(object: Record<string, unknown>, field: string, file: string): string {
  const value = object[field];
  if (typeof value !== 'string') throw new Error(`${file}: "${field}" is not a string`);
  return value;
}

/** A workspace package's version, its dependencies other than workspace ones, and its peer dependencies. */
function workspacePackage(dir: string): {
  version: string;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
} {
  const file = join(ROOT, dir, 'package.json');
  const json = readObject(file);
  const versions = (field: string): Record<string, string> => {
    const found: Record<string, string> = {};
    const raw = json[field];
    if (typeof raw === 'object' && raw !== null) {
      for (const [name, version] of Object.entries(raw)) {
        if (typeof version !== 'string')
          throw new Error(`${file}: ${name}'s version is not a string`);
        if (!version.startsWith('workspace:')) found[name] = version;
      }
    }
    return found;
  };
  return {
    version: stringField(json, 'version', file),
    dependencies: versions('dependencies'),
    peerDependencies: versions('peerDependencies'),
  };
}

/** Every file under `dir`, relative, `/`-separated, sorted. */
function filesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(dir, path).split('\\').join('/'));
    }
  };
  walk(dir);
  return found.sort();
}

/** A page of docs/agents/ as it reads once published, filled as the homepage serves it (apps/home `src/agent-docs.ts`). */
function agentDoc(page: string): string {
  const text = agentDocsAt(readFileSync(join(ROOT, 'docs', 'agents', `${page}.md`), 'utf8'), true)
    .replaceAll('%ORIGIN%', DOCS_ORIGIN)
    .replaceAll('%AGENT_SITE%', DEFAULT_API_URL);
  const left = /%[A-Z_]+%/u.exec(text);
  if (left !== null) problems.push(`docs/agents/${page}.md: unfilled ${left[0]}`);
  return text;
}

function tsc(project: string, outDir: string): void {
  run(TSC, ['-p', join(ROOT, project), '--outDir', outDir], ROOT);
}

function copyBuilt(from: string, to: string): void {
  for (const file of filesUnder(from)) {
    if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
    mkdirSync(dirname(join(to, file)), { recursive: true });
    cpSync(join(from, file), join(to, file));
  }
}

/** The SDK's top-level files import wallet-core by name: point them at the copy in dist/wallet-core/. */
function rewriteWalletCore(distDir: string): void {
  for (const file of readdirSync(distDir)) {
    if (!file.endsWith('.js') && !file.endsWith('.d.ts')) continue;
    const path = join(distDir, file);
    const code = readFileSync(path, 'utf8');
    const rewritten = code
      .replaceAll(`'@nyknyc/wallet-core'`, `'./wallet-core/index.js'`)
      .replaceAll(`"@nyknyc/wallet-core"`, `"./wallet-core/index.js"`);
    if (rewritten !== code) writeFileSync(path, rewritten);
  }
}

/** The generated package.json; `node: null` = a browser package (no `engines`). */
function packageJson(
  fields: Record<string, unknown>,
  {
    repo = SOURCE_REPO,
    node = '>=24',
    files = ['dist'],
  }: { repo?: string; node?: string | null; files?: readonly string[] } = {},
): string {
  return `${JSON.stringify(
    {
      ...fields,
      license: 'MIT',
      homepage: HOMEPAGE,
      repository: { type: 'git', url: `git+${repo}.git` },
      type: 'module',
      ...(node === null ? {} : { engines: { node } }),
      files,
      publishConfig: { access: 'public' },
    },
    null,
    2,
  )}\n`;
}

/**
 * Checks a staged npm package, packs it, and checks the tarball lists exactly the staged files. Built files may
 * import the exact dependencies, the peers (ranges) and, unless `browser`, Node built-ins.
 */
function packNpm(
  stageDir: string,
  dependencies: Record<string, string>,
  {
    peers = {},
    browser = false,
    shrinkwrap = false,
  }: { peers?: Record<string, string>; browser?: boolean; shrinkwrap?: boolean } = {},
): string {
  const staged = filesUnder(stageDir);
  const name = relative(STAGE, stageDir);
  problems.push(...npmFileProblems(staged, { shrinkwrap }).map((problem) => `${name}: ${problem}`));
  problems.push(...versionProblems(dependencies).map((problem) => `${name}: ${problem}`));
  problems.push(...peerRangeProblems(peers).map((problem) => `${name}: ${problem}`));
  for (const file of staged.filter((path) => path.endsWith('.js') || path.endsWith('.d.ts')))
    problems.push(
      ...importProblems(
        `${name}/${file}`,
        readFileSync(join(stageDir, file), 'utf8'),
        { ...dependencies, ...peers },
        { nodeBuiltins: !browser },
      ),
    );
  const tarball = run(
    'npm',
    ['pack', '--ignore-scripts', '--pack-destination', OUT, '--silent'],
    stageDir,
  ).trim();
  const listed = run('tar', ['-tzf', join(OUT, tarball)], OUT)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.replace(/^package\//, ''))
    .sort();
  if (JSON.stringify(listed) !== JSON.stringify(staged))
    problems.push(`${name}: the tarball's files differ from the staged ones`);
  return tarball;
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const walletCore = workspacePackage('packages/wallet-core');
const agent = workspacePackage('packages/agent');
const mcp = workspacePackage('packages/mcp');
const pyproject = readFileSync(join(ROOT, 'packages', 'python', 'pyproject.toml'), 'utf8');
const pythonVersion = /^version = "([^"]+)"$/m.exec(pyproject)?.[1];
if (agent.version !== mcp.version || agent.version !== pythonVersion)
  problems.push(
    `versions differ: agent ${agent.version}, mcp ${mcp.version}, python ${String(pythonVersion)}`,
  );
const mcpServerVersion = /version: '([^']+)'/.exec(
  readFileSync(join(ROOT, 'packages', 'mcp', 'src', 'info.ts'), 'utf8'),
)?.[1];
if (mcpServerVersion !== mcp.version)
  problems.push(`packages/mcp/src/info.ts says ${String(mcpServerVersion)}`);

// The agent SDK's dependencies = its own + wallet-core's, which must agree where both name one.
const agentDependencies: Record<string, string> = { ...agent.dependencies };
for (const [name, version] of Object.entries(walletCore.dependencies)) {
  const own = agentDependencies[name];
  if (own !== undefined && own !== version)
    problems.push(`${name}: agent ${own}, wallet-core ${version}`);
  agentDependencies[name] = version;
}
const sorted = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

// --- @nyknyc/agent ---
tsc('packages/wallet-core/tsconfig.npm.json', join(BUILD, 'wallet-core'));
tsc('packages/agent/tsconfig.npm.json', join(BUILD, 'agent'));
const agentStage = join(STAGE, 'agent');
copyBuilt(join(BUILD, 'agent', 'agent', 'src'), join(agentStage, 'dist'));
copyBuilt(join(BUILD, 'wallet-core'), join(agentStage, 'dist', 'wallet-core'));
rewriteWalletCore(join(agentStage, 'dist'));
writeFileSync(
  join(agentStage, 'package.json'),
  packageJson({
    name: '@nyknyc/agent',
    version: agent.version,
    description:
      "NYKNYC agent wallets for Node.js: an AI agent's own small wallet, network fees paid by its owner (testnets)",
    keywords: ['nyknyc', 'ai-agent', 'wallet', 'ethereum', 'account-abstraction', 'erc-4337'],
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    dependencies: sorted(agentDependencies),
  }),
);
writeFileSync(join(agentStage, 'README.md'), agentDoc('node'));
cpSync(join(ROOT, 'packages', 'agent', 'LICENSE'), join(agentStage, 'LICENSE'));
const agentTarball = packNpm(agentStage, agentDependencies);

// --- @nyknyc/mcp ---
tsc('packages/mcp/tsconfig.npm.json', join(BUILD, 'mcp'));
const mcpStage = join(STAGE, 'mcp');
copyBuilt(join(BUILD, 'mcp', 'mcp', 'src'), join(mcpStage, 'dist'));
const mcpDependencies = sorted({ ...mcp.dependencies, '@nyknyc/agent': agent.version });
writeFileSync(
  join(mcpStage, 'package.json'),
  packageJson(
    {
      name: '@nyknyc/mcp',
      version: mcp.version,
      description:
        "NYKNYC's MCP server: your AI agent's own wallet in Claude, Cursor or any MCP client (local, stdio)",
      keywords: ['nyknyc', 'mcp', 'model-context-protocol', 'ai-agent', 'wallet', 'ethereum'],
      bin: { 'nyknyc-mcp': 'dist/main.js' },
      exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
      dependencies: mcpDependencies,
    },
    { files: ['dist', 'npm-shrinkwrap.json'] },
  ),
);
// The command's whole tree, pinned (scripts/mcp-shrinkwrap.ts): checked, then the built agent tarball's integrity in.
const shrinkwrapFile = join(ROOT, 'packages', 'mcp', 'npm-shrinkwrap.json');
const shrinkwrap = readObject(shrinkwrapFile);
const shrinkwrapIssues = shrinkwrapProblems(shrinkwrap, {
  name: '@nyknyc/mcp',
  version: mcp.version,
  dependencies: mcpDependencies,
  sibling: { name: '@nyknyc/agent', version: agent.version, dependencies: agentDependencies },
  locked: pnpmLocked(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')),
});
problems.push(...shrinkwrapIssues.map((problem) => `packages/mcp/npm-shrinkwrap.json: ${problem}`));
if (shrinkwrapIssues.length > 0)
  problems.push(
    'packages/mcp/npm-shrinkwrap.json is stale: run `just mcp-shrinkwrap` (network: npm read)',
  );
const agentIntegrity = `sha512-${createHash('sha512')
  .update(readFileSync(join(OUT, agentTarball)))
  .digest('base64')}`;
writeFileSync(
  join(mcpStage, 'npm-shrinkwrap.json'),
  `${JSON.stringify(withSiblingIntegrity(shrinkwrap, '@nyknyc/agent', agentIntegrity), null, 2)}\n`,
);
writeFileSync(join(mcpStage, 'README.md'), agentDoc('mcp'));
cpSync(join(ROOT, 'packages', 'mcp', 'LICENSE'), join(mcpStage, 'LICENSE'));
if (!readFileSync(join(mcpStage, 'dist', 'main.js'), 'utf8').startsWith('#!/usr/bin/env node\n'))
  problems.push('mcp: dist/main.js has no `#!/usr/bin/env node` line');
const mcpTarball = packNpm(mcpStage, mcpDependencies, { shrinkwrap: true });

// --- @nyknyc/wagmi-connector (not in the exported agents repository) ---
function packConnector(): string {
  const connector = workspacePackage('packages/connector');
  tsc('packages/connector/tsconfig.npm.json', join(BUILD, 'connector'));
  const connectorStage = join(STAGE, 'connector');
  copyBuilt(join(BUILD, 'connector'), join(connectorStage, 'dist'));
  writeFileSync(
    join(connectorStage, 'package.json'),
    packageJson(
      {
        name: '@nyknyc/wagmi-connector',
        version: connector.version,
        description:
          'NYKNYC for wagmi: your users sign in with Google or email and approve with Face ID in a NYKNYC popup',
        keywords: [
          'nyknyc',
          'wagmi',
          'connector',
          'wallet',
          'ethereum',
          'passkey',
          'account-abstraction',
          'erc-4337',
        ],
        sideEffects: false,
        exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
        dependencies: sorted(connector.dependencies),
        peerDependencies: sorted(connector.peerDependencies),
      },
      { repo: CONNECTOR_REPO, node: null },
    ),
  );
  cpSync(join(ROOT, 'packages', 'connector', 'README.md'), join(connectorStage, 'README.md'));
  cpSync(join(ROOT, 'packages', 'connector', 'LICENSE'), join(connectorStage, 'LICENSE'));
  return packNpm(connectorStage, connector.dependencies, {
    peers: connector.peerDependencies,
    browser: true,
  });
}
const connectorTarball = existsSync(join(ROOT, 'packages', 'connector')) ? packConnector() : null;

// --- nyknyc (Python) ---
const pythonStage = join(STAGE, 'python');
const pythonSource = join(ROOT, 'packages', 'python');
mkdirSync(join(pythonStage, 'src', 'nyknyc'), { recursive: true });
for (const file of ['pyproject.toml', 'LICENSE', '.python-version'])
  cpSync(join(pythonSource, file), join(pythonStage, file));
for (const file of readdirSync(join(pythonSource, 'src', 'nyknyc')))
  if (file.endsWith('.py') || file === 'py.typed')
    cpSync(join(pythonSource, 'src', 'nyknyc', file), join(pythonStage, 'src', 'nyknyc', file));
writeFileSync(join(pythonStage, 'README.md'), agentDoc('python'));
// uv's own build backend, no network (`uv_build` is pinned to the uv the repo pins: CI, CLAUDE.md).
run(
  'uv',
  ['build', '--wheel', '--offline', '--no-sources', '--quiet', '--out-dir', OUT],
  pythonStage,
);
const wheel = `nyknyc-${String(pythonVersion)}-py3-none-any.whl`;
if (!existsSync(join(OUT, wheel))) problems.push(`no ${wheel}`);
else {
  const listing = run(
    'python3',
    [
      '-I',
      '-c',
      'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print("\\n".join(z.namelist())); ' +
        'print("@@METADATA@@"); print(z.read(sys.argv[2]).decode())',
      join(OUT, wheel),
      `nyknyc-${String(pythonVersion)}.dist-info/METADATA`,
    ],
    OUT,
  );
  const [names = '', metadata = ''] = listing.split('@@METADATA@@\n');
  const pinned = /^dependencies = \[(.*)\]$/m
    .exec(pyproject)?.[1]
    ?.split(',')
    .map((entry) => entry.trim().replaceAll('"', ''));
  problems.push(
    ...wheelFileProblems(
      names.split('\n').filter((line) => line !== ''),
      String(pythonVersion),
    ).map((problem) => `python: ${problem}`),
    ...wheelMetadataProblems(metadata, pinned ?? []).map((problem) => `python: ${problem}`),
  );
}

if (problems.length > 0) {
  for (const problem of problems) process.stderr.write(`sdk-pack: ${problem}\n`);
  process.exit(1);
}
for (const file of [agentTarball, mcpTarball, wheel, connectorTarball])
  if (file !== null) process.stdout.write(`dist/sdk/${file}\n`);

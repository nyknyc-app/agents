// `just mcp-shrinkwrap` (AG10c; network: npm is only read): writes packages/mcp/npm-shrinkwrap.json, the lockfile that
// `@nyknyc/mcp` publishes with. npm honours a published package's shrinkwrap, so `npx -y @nyknyc/mcp` installs
// exactly this tree instead of whatever its transitive ranges allow that day (docs/ag10b/README.md "Found").
//
// How: npm resolves the command's dependencies with `--package-lock-only` (no install, no scripts, `--before` 7 days)
// in a throwaway folder, `@nyknyc/agent` standing in as a tarball with only its package.json. Any version not in
// pnpm's own tree of the command (`pnpm list`) is pinned (an npm `override`) to the one version pnpm resolved there, so
// the command runs on the bytes this repo tests. Then `@nyknyc/agent`'s entry points at the registry with no integrity:
// scripts/sdk-pack.ts adds the built tarball's (wallet-core changes would otherwise make this file stale) and checks
// the rest with `shrinkwrapProblems`. Run it again when a dependency of agent, wallet-core or mcp changes (`just
// sdk-pack` says so).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pnpmLocked, registryTarball, shrinkwrapProblems } from './sdk-pack-rules.ts';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'packages', 'mcp', 'npm-shrinkwrap.json');

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readJson(file: string): Json {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isRecord(value)) throw new Error(`${file}: not an object`);
  return value;
}

/** A workspace package's version and its dependencies other than workspace ones. */
function workspacePackage(dir: string): { version: string; dependencies: Record<string, string> } {
  const json = readJson(join(ROOT, dir, 'package.json'));
  const dependencies: Record<string, string> = {};
  if (isRecord(json['dependencies']))
    for (const [name, version] of Object.entries(json['dependencies']))
      if (typeof version === 'string' && !version.startsWith('workspace:'))
        dependencies[name] = version;
  if (typeof json['version'] !== 'string') throw new Error(`${dir}: no version`);
  return { version: json['version'], dependencies };
}

function fail(message: string): never {
  process.stderr.write(`mcp-shrinkwrap: ${message}\n`);
  process.exit(1);
}

const agent = workspacePackage('packages/agent');
const walletCore = workspacePackage('packages/wallet-core');
const mcp = workspacePackage('packages/mcp');
// As scripts/sdk-pack.ts builds them (it checks this file's result against its own).
const agentDependencies = { ...agent.dependencies, ...walletCore.dependencies };
const mcpDependencies = { ...mcp.dependencies, '@nyknyc/agent': agent.version };
const lockfile = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
const locked = pnpmLocked(lockfile);
// The versions pnpm resolved for the command's own tree (mcp → agent → wallet-core), name → versions.
const pnpmTree = new Map<string, Set<string>>();
{
  const listed: unknown = JSON.parse(
    execFileSync(
      'pnpm',
      ['--filter', '@nyknyc/mcp', 'list', '--prod', '--depth', 'Infinity', '--json'],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    ),
  );
  const walk = (dependencies: unknown) => {
    if (!isRecord(dependencies)) return;
    for (const [name, node] of Object.entries(dependencies)) {
      if (!isRecord(node) || typeof node['version'] !== 'string') continue;
      if (!node['version'].startsWith('link:'))
        pnpmTree.set(name, (pnpmTree.get(name) ?? new Set()).add(node['version']));
      walk(node['dependencies']);
    }
  };
  const projects: unknown[] = Array.isArray(listed) ? listed : [];
  for (const project of projects) if (isRecord(project)) walk(project['dependencies']);
}

const work = mkdtempSync(join(tmpdir(), 'nyknyc-mcp-shrinkwrap-'));
try {
  // @nyknyc/agent as npm will see it on the registry: only its package.json matters for resolving.
  const stub = join(work, 'agent');
  mkdirSync(stub);
  writeFileSync(
    join(stub, 'package.json'),
    JSON.stringify({
      name: '@nyknyc/agent',
      version: agent.version,
      dependencies: agentDependencies,
    }),
  );
  const stubTarball = execFileSync(
    'npm',
    ['pack', '--ignore-scripts', '--silent', '--pack-destination', work],
    {
      cwd: stub,
      encoding: 'utf8',
    },
  ).trim();
  const gen = join(work, 'gen');
  mkdirSync(gen);
  const before = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

  const overrides: Record<string, string> = {};
  let shrinkwrap: Json = {};
  for (let round = 0; ; round += 1) {
    writeFileSync(
      join(gen, 'package.json'),
      JSON.stringify({
        name: '@nyknyc/mcp',
        version: mcp.version,
        dependencies: { ...mcpDependencies, '@nyknyc/agent': `file:../${stubTarball}` },
        overrides,
      }),
    );
    rmSync(join(gen, 'package-lock.json'), { force: true });
    execFileSync(
      'npm',
      [
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `--before=${before}`,
      ],
      { cwd: gen, stdio: ['ignore', 'ignore', 'inherit'] },
    );
    shrinkwrap = readJson(join(gen, 'package-lock.json'));
    const packages = isRecord(shrinkwrap['packages']) ? shrinkwrap['packages'] : {};
    let added = false;
    for (const [key, entry] of Object.entries(packages)) {
      const name = key.split('node_modules/').at(-1) ?? '';
      if (key === '' || name === '@nyknyc/agent' || !isRecord(entry)) continue;
      // In pnpm's own tree of the command, not merely somewhere in pnpm-lock.yaml (another app's version would be
      // missing from the exported repository's pruned lockfile).
      if (pnpmTree.get(name)?.has(String(entry['version'])) === true) continue;
      const pnpmVersions = [...(pnpmTree.get(name) ?? [])];
      const only = pnpmVersions.length === 1 ? pnpmVersions[0] : undefined;
      if (only === undefined || overrides[name] !== undefined)
        fail(
          `npm picks ${name}@${String(entry['version'])}, not in pnpm-lock.yaml, and pnpm's tree has ${JSON.stringify(pnpmVersions)}: pin it by hand`,
        );
      overrides[name] = only;
      added = true;
    }
    if (!added) break;
    if (round === 3) fail('the overrides do not settle');
  }

  // The published shape: @nyknyc/agent from the registry at its version; sdk-pack.ts fills its integrity.
  const packages = isRecord(shrinkwrap['packages']) ? shrinkwrap['packages'] : {};
  const root = isRecord(packages['']) ? packages[''] : {};
  const agentEntry = isRecord(packages['node_modules/@nyknyc/agent'])
    ? packages['node_modules/@nyknyc/agent']
    : fail('npm left out @nyknyc/agent');
  // The stub's own integrity, version and `file:` source go; the rest (license, dependencies, engines) stays.
  const agentRest = Object.fromEntries(
    Object.entries(agentEntry).filter(
      ([field]) => !['integrity', 'version', 'resolved'].includes(field),
    ),
  );
  const result: Json = {
    ...shrinkwrap,
    packages: {
      ...packages,
      '': { ...root, dependencies: mcpDependencies },
      'node_modules/@nyknyc/agent': {
        version: agent.version,
        resolved: registryTarball('@nyknyc/agent', agent.version),
        ...agentRest,
      },
    },
  };
  const problems = shrinkwrapProblems(result, {
    name: '@nyknyc/mcp',
    version: mcp.version,
    dependencies: mcpDependencies,
    sibling: { name: '@nyknyc/agent', version: agent.version, dependencies: agentDependencies },
    locked,
  });
  if (problems.length > 0) fail(problems.join('\n'));
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
  const count = Object.keys(packages).length - 1;
  process.stdout.write(
    `packages/mcp/npm-shrinkwrap.json: ${String(count)} packages` +
      (Object.keys(overrides).length > 0
        ? `, pinned to pnpm-lock.yaml: ${JSON.stringify(overrides)}`
        : '') +
      '\n',
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}

// The rules a publishable SDK package must meet (AG10b, scripts/sdk-pack.ts runs them on every build, so `just check`
// fails before a bad package could be published). Pure functions over file lists and texts.

/** Bare module specifiers a built `.js` / `.d.ts` file imports: `from '…'`, `import '…'`, `import('…')`. */
export function bareImports(code: string): Set<string> {
  const found = new Set<string>();
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined && !specifier.startsWith('.')) found.add(specifier);
    }
  }
  return found;
}

/** The package a specifier belongs to: `viem/accounts` → `viem`, `@zerodev/sdk/x` → `@zerodev/sdk`. */
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

/**
 * Problems with one npm package's files: only package.json, README.md, LICENSE and dist/ `.js` + `.d.ts`; with
 * `shrinkwrap` (a command: `@nyknyc/mcp`) also npm-shrinkwrap.json.
 */
export function npmFileProblems(
  files: readonly string[],
  { shrinkwrap = false }: { shrinkwrap?: boolean } = {},
): string[] {
  const problems: string[] = [];
  const top = [
    'package.json',
    'README.md',
    'LICENSE',
    ...(shrinkwrap ? ['npm-shrinkwrap.json'] : []),
  ];
  for (const required of [...top, 'dist/index.js', 'dist/index.d.ts'])
    if (!files.includes(required)) problems.push(`missing ${required}`);
  for (const file of files) {
    if (top.includes(file)) continue;
    if (!file.startsWith('dist/')) problems.push(`unexpected file ${file}`);
    else if (!file.endsWith('.js') && !file.endsWith('.d.ts'))
      problems.push(`not .js/.d.ts: ${file}`);
    else if (/(^|\/)(test-support|scripts)\/|\.test\.|(^|\/)test\//.test(file))
      problems.push(`test or script code: ${file}`);
  }
  return problems;
}

/**
 * Problems with the imports of one built file: every bare import must be a Node built-in (`node:`, not in a browser
 * package) or a package the package.json names (`allowed`: its dependencies and peers); never a workspace-only package
 * (wallet-core is copied in, never published).
 */
export function importProblems(
  file: string,
  code: string,
  allowed: Readonly<Record<string, string>>,
  { nodeBuiltins = true }: { nodeBuiltins?: boolean } = {},
): string[] {
  const problems: string[] = [];
  for (const specifier of bareImports(code)) {
    if (specifier.startsWith('node:')) {
      if (!nodeBuiltins) problems.push(`${file} imports ${specifier} (a browser package)`);
      continue;
    }
    if (specifier.startsWith('@nyknyc/wallet-core'))
      problems.push(`${file} imports ${specifier} (never published: copied into dist/wallet-core)`);
    else if (!(packageOf(specifier) in allowed))
      problems.push(`${file} imports ${specifier}, not a dependency`);
  }
  return problems;
}

/** Problems with dependency versions: exact only (CLAUDE.md "Dependencies"). */
export function versionProblems(dependencies: Readonly<Record<string, string>>): string[] {
  return Object.entries(dependencies)
    .filter(([, version]) => !/^\d+\.\d+\.\d+$/.test(version))
    .map(([name, version]) => `${name}@${version} is not an exact version`);
}

/**
 * Problems with peer dependency ranges: `^X.Y.Z` only (one major, an explicit lowest version that
 * `just connector-packed-e2e` installs and checks), never `*`, `x` or an open `>=`.
 */
export function peerRangeProblems(peers: Readonly<Record<string, string>>): string[] {
  return Object.entries(peers)
    .filter(([, range]) => !/^\^\d+\.\d+\.\d+$/.test(range))
    .map(([name, range]) => `peer ${name}@${range} is not ^X.Y.Z`);
}

/** Problems with the wheel's files: only the `nyknyc` module's `.py` + `py.typed` and the dist-info. */
export function wheelFileProblems(files: readonly string[], version: string): string[] {
  const info = `nyknyc-${version}.dist-info/`;
  const problems: string[] = [];
  for (const required of [
    'nyknyc/__init__.py',
    'nyknyc/py.typed',
    `${info}METADATA`,
    `${info}licenses/LICENSE`,
  ])
    if (!files.includes(required)) problems.push(`missing ${required}`);
  for (const file of files) {
    if (file.startsWith(info) || file.endsWith('/')) continue;
    if (!/^nyknyc\/[a-z_0-9]+\.py$/.test(file) && file !== 'nyknyc/py.typed')
      problems.push(`unexpected file ${file}`);
  }
  return problems;
}

/** Problems with the wheel's METADATA: exactly the two pinned runtime dependencies, Python ≥ 3.11, MIT. */
export function wheelMetadataProblems(metadata: string, pinned: readonly string[]): string[] {
  const lines = metadata.split('\n');
  const requires = lines
    .filter((line) => line.startsWith('Requires-Dist:'))
    .map((line) => line.slice(14).trim());
  const problems: string[] = [];
  if (JSON.stringify([...requires].sort()) !== JSON.stringify([...pinned].sort()))
    problems.push(`Requires-Dist ${JSON.stringify(requires)} ≠ ${JSON.stringify(pinned)}`);
  if (!lines.includes('Requires-Python: >=3.11')) problems.push('Requires-Python is not >=3.11');
  if (!lines.includes('License-Expression: MIT')) problems.push('License-Expression is not MIT');
  return problems;
}

/** The npm registry's tarball URL of a package version (what npm writes as `resolved`). */
export function registryTarball(name: string, version: string): string {
  return `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1) ?? name}-${version}.tgz`;
}

/** `name@version` → integrity of every package in a pnpm-lock.yaml (all its documents). */
export function pnpmLocked(lockfile: string): Map<string, string> {
  const locked = new Map<string, string>();
  const entry =
    /^ {2}'?((?:@[^@\s'/]+\/)?[^@\s']+)@([^'():\s]+)'?:\n {4}resolution: \{integrity: ([^}\s]+)\}/gm;
  for (const match of lockfile.matchAll(entry))
    if (match[1] !== undefined && match[2] !== undefined && match[3] !== undefined)
      locked.set(`${match[1]}@${match[2]}`, match[3]);
  return locked;
}

/** What `@nyknyc/mcp`'s npm-shrinkwrap.json must say (scripts/mcp-shrinkwrap.ts writes it, sdk-pack.ts checks it). */
export type ShrinkwrapExpected = {
  readonly name: string;
  readonly version: string;
  readonly dependencies: Readonly<Record<string, string>>;
  /** The sibling package published with it (`@nyknyc/agent`): from the registry, its integrity filled at pack time. */
  readonly sibling: {
    readonly name: string;
    readonly version: string;
    readonly dependencies: Readonly<Record<string, string>>;
  };
  /** pnpmLocked(this repo's pnpm-lock.yaml): every other package must be one of these, same bytes. */
  readonly locked: ReadonlyMap<string, string>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sameRecord = (a: unknown, b: Readonly<Record<string, string>>): boolean =>
  isRecord(a) &&
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * Problems with the MCP command's npm-shrinkwrap.json (AG10c): npm honours it when `npx -y @nyknyc/mcp` installs the
 * command, so its users get exactly the tree tested here. Lockfile v3 for exactly this package; the sibling at its
 * version from the registry, with no integrity yet (sdk-pack.ts adds the built tarball's); every other package from
 * the registry with the integrity this repo's pnpm-lock.yaml has for that version, no install scripts, no links.
 */
export function shrinkwrapProblems(shrinkwrap: unknown, expected: ShrinkwrapExpected): string[] {
  if (!isRecord(shrinkwrap) || !isRecord(shrinkwrap['packages'])) return ['not a lockfile'];
  const problems: string[] = [];
  if (shrinkwrap['lockfileVersion'] !== 3) problems.push('lockfileVersion is not 3');
  if (shrinkwrap['name'] !== expected.name || shrinkwrap['version'] !== expected.version)
    problems.push(`not ${expected.name}@${expected.version}`);
  const packages = shrinkwrap['packages'];
  const root = packages[''];
  if (!isRecord(root) || !sameRecord(root['dependencies'], expected.dependencies))
    problems.push("the root's dependencies differ from the package's");
  const siblingKey = `node_modules/${expected.sibling.name}`;
  let sawSibling = false;
  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    const name = key.split('node_modules/').at(-1) ?? '';
    if (
      !key.startsWith('node_modules/') ||
      !isRecord(entry) ||
      typeof entry['version'] !== 'string'
    ) {
      problems.push(`${key}: not a package entry`);
      continue;
    }
    const version = entry['version'];
    if (entry['link'] !== undefined) problems.push(`${key}: a link`);
    if (entry['hasInstallScript'] !== undefined) problems.push(`${key}: has an install script`);
    if (entry['resolved'] !== registryTarball(name, version))
      problems.push(`${key}: not from the npm registry`);
    if (key === siblingKey) {
      sawSibling = true;
      if (version !== expected.sibling.version)
        problems.push(`${key}: not ${expected.sibling.version}`);
      if (!sameRecord(entry['dependencies'], expected.sibling.dependencies))
        problems.push(`${key}: its dependencies differ from the package's`);
      if (entry['integrity'] !== undefined)
        problems.push(`${key}: integrity is filled at pack time`);
    } else if (name === expected.sibling.name) problems.push(`${key}: a second ${name}`);
    else {
      const locked = expected.locked.get(`${name}@${version}`);
      if (locked === undefined)
        problems.push(`${key}: ${name}@${version} is not in pnpm-lock.yaml`);
      else if (entry['integrity'] !== locked)
        problems.push(`${key}: integrity differs from pnpm-lock.yaml's`);
    }
  }
  if (!sawSibling) problems.push(`no ${siblingKey}`);
  return problems;
}

/** The shrinkwrap with the sibling's integrity put right after its `resolved`, as npm writes it. */
export function withSiblingIntegrity(
  shrinkwrap: Readonly<Record<string, unknown>>,
  siblingName: string,
  integrity: string,
): Record<string, unknown> {
  const packages = isRecord(shrinkwrap['packages']) ? shrinkwrap['packages'] : {};
  const key = `node_modules/${siblingName}`;
  const entry = isRecord(packages[key]) ? packages[key] : {};
  const { version, resolved, ...rest } = entry;
  return {
    ...shrinkwrap,
    packages: { ...packages, [key]: { version, resolved, integrity, ...rest } },
  };
}

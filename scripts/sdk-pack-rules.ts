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

/** Problems with one npm package's files: only package.json, README.md, LICENSE and dist/ `.js` + `.d.ts`. */
export function npmFileProblems(files: readonly string[]): string[] {
  const problems: string[] = [];
  for (const required of [
    'package.json',
    'README.md',
    'LICENSE',
    'dist/index.js',
    'dist/index.d.ts',
  ])
    if (!files.includes(required)) problems.push(`missing ${required}`);
  for (const file of files) {
    if (['package.json', 'README.md', 'LICENSE'].includes(file)) continue;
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

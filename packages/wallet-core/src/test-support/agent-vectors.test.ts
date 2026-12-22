import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildAgentVectors } from './agent-vectors.ts';

// The fixture is also checked by the Python SDK (packages/python tests/test_vectors.py): both compute the same bytes.
const fixture: unknown = JSON.parse(
  readFileSync(
    new URL('../../../python/tests/fixtures/agent-vectors.json', import.meta.url),
    'utf8',
  ),
);

describe('agent-vectors.json (bytes shared with the Python SDK)', () => {
  it('wallet-core still produces every byte of the fixture', async () => {
    expect(JSON.parse(JSON.stringify(await buildAgentVectors()))).toEqual(fixture);
  });

  it('refuses and allows calls in both directions (the fixture tests something)', async () => {
    const { refusals, typedDataChecks } = await buildAgentVectors();
    const flags = (refusals as { refused: boolean }[]).map((r) => r.refused);
    expect(flags).toContain(true);
    expect(flags).toContain(false);
    expect(typedDataChecks.some((c) => c.warnings.length === 0)).toBe(true);
    expect(typedDataChecks.some((c) => c.warnings.includes('other-chain'))).toBe(true);
    expect(typedDataChecks.some((c) => c.warnings.includes('token-permission'))).toBe(true);
  });
});

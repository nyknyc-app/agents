import { hashTypedData } from 'viem';
import type { TypedDataDefinition } from 'viem';
import { describe, expect, it } from 'vitest';
import { AGENT_APPROVAL_PURPOSE, agentApprovalMessage, isNyknycDomain } from './agent-approval.ts';
import { signerRegistrationHash } from './signer-registration.ts';

const AGENT = '7d3f0f0e-1b8a-4c55-9a51-0d7c8e7b6a11';
const SIGNER = '0x00000000000000000000000000000000000000a1';

describe('the owner turning an agent on (AG9 A1/A2)', () => {
  it('names the agent, its key, the limit and the chain', () => {
    const message = agentApprovalMessage({
      agentId: AGENT,
      signer: SIGNER,
      dailyLimitMicros: 1_000_000n,
      chainId: 84532,
    });
    if (message.kind !== 'typed_data') throw new Error('typed data expected');
    expect(message.typedData.domain).toEqual({ name: 'NYKNYC', version: '1', chainId: 84532 });
    expect(message.typedData.message).toEqual({
      purpose: AGENT_APPROVAL_PURPOSE,
      agent: AGENT,
      signer: SIGNER,
      dailyLimitMicros: 1_000_000n,
    });
    const hash = (overrides: Partial<Parameters<typeof agentApprovalMessage>[0]>) => {
      const m = agentApprovalMessage({
        agentId: AGENT,
        signer: SIGNER,
        dailyLimitMicros: 1_000_000n,
        chainId: 84532,
        ...overrides,
      });
      if (m.kind !== 'typed_data') throw new Error('typed data expected');
      return hashTypedData(m.typedData);
    };
    const base = hash({});
    expect(hash({ signer: '0x00000000000000000000000000000000000000a2' })).not.toBe(base);
    expect(hash({ dailyLimitMicros: 2_000_000n })).not.toBe(base);
    expect(hash({ chainId: 11155111 })).not.toBe(base);
    // Not the agent key's own registration digest (another type, so another hash).
    expect(base).not.toBe(
      signerRegistrationHash({ purpose: 'agent signer', account: AGENT, signer: SIGNER }),
    );
  });

  it('refuses a malformed agent id or a limit of 0', () => {
    const ok = { agentId: AGENT, signer: SIGNER, dailyLimitMicros: 1n, chainId: 84532 } as const;
    expect(() => agentApprovalMessage({ ...ok, agentId: 'x' })).toThrow();
    expect(() => agentApprovalMessage({ ...ok, dailyLimitMicros: 0n })).toThrow();
  });

  it("recognises NYKNYC's own domain, so the popup can refuse it from partners", () => {
    const message = agentApprovalMessage({
      agentId: AGENT,
      signer: SIGNER,
      dailyLimitMicros: 1n,
      chainId: 84532,
    });
    if (message.kind !== 'typed_data') throw new Error('typed data expected');
    expect(isNyknycDomain(message.typedData)).toBe(true);
    const note = (domain: TypedDataDefinition['domain']): TypedDataDefinition => ({
      domain,
      types: { Note: [{ name: 'text', type: 'string' }] },
      primaryType: 'Note',
      message: { text: 'x' },
    });
    for (const name of ['NYKNYC', 'nyknyc', 'N Y K N Y C', 'Nyk-nyc', 'nyknyc.app'])
      expect(isNyknycDomain(note({ name })), name).toBe(true);
    expect(
      isNyknycDomain({
        domain: { name: 'Mail' },
        types: { NyknycAgent: [{ name: 'text', type: 'string' }] },
        primaryType: 'NyknycAgent',
        message: { text: 'x' },
      }),
    ).toBe(true);
    expect(isNyknycDomain(note({ name: 'Mail' }))).toBe(false);
    expect(isNyknycDomain(note({}))).toBe(false);
  });
});

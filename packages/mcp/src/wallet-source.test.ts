// Opening the wallet on the first tool call: once, again after a failure, a missing key file made by createWallet.
import type { AgentOptions, AgentWallet } from '@nyknyc/agent';
import { describe, expect, it } from 'vitest';
import { walletSource } from './wallet-source.ts';
import type { Openers } from './wallet-source.ts';

const base = { apiKey: 'k', ownerWallet: '0x' } as const;
const wallet = { address: '0x1' } as unknown as AgentWallet;

function openers(state: { files: Set<string>; log: string[]; fail: number }): Openers {
  return {
    exists: (file) => Promise.resolve(state.files.has(file)),
    create: (options) => {
      state.log.push(`create ${options.key.file}`);
      state.files.add(options.key.file);
      if (state.fail-- > 0) return Promise.reject(new Error('NYKNYC refused'));
      return Promise.resolve(wallet);
    },
    open: (options) => {
      state.log.push(`open ${'file' in options.key ? options.key.file : 'env'}`);
      if (state.fail-- > 0) return Promise.reject(new Error('down'));
      return Promise.resolve(wallet);
    },
  };
}

describe('walletSource', () => {
  it('opens once and shares it; a failure is not kept', async () => {
    const state = { files: new Set(['/k.json']), log: [] as string[], fail: 1 };
    const source = walletSource(
      (): AgentOptions => ({ ...base, key: { file: '/k.json' } }),
      openers(state),
    );
    await expect(source()).rejects.toThrow('down');
    const [a, b] = await Promise.all([source(), source()]);
    expect(a).toBe(wallet);
    expect(b).toBe(wallet);
    expect(state.log).toEqual(['open /k.json', 'open /k.json']);
  });

  it('a missing key file is made by createWallet; after a failed registration the error says what to do', async () => {
    const state = { files: new Set<string>(), log: [] as string[], fail: 1 };
    const source = walletSource(
      (): AgentOptions => ({ ...base, key: { file: '/new.json' } }),
      openers(state),
    );
    await expect(source()).rejects.toThrow(
      /NYKNYC refused \(a new agent key file was made at \/new.json just now/,
    );
    expect(await source()).toBe(wallet);
    expect(state.log).toEqual(['create /new.json', 'open /new.json']);
  });

  it('settings that fail to load fail the call, every time, with their own words', async () => {
    const state = { files: new Set<string>(), log: [] as string[], fail: 0 };
    const source = walletSource(() => {
      throw new Error('NYKNYC_API_KEY is missing or not valid');
    }, openers(state));
    await expect(source()).rejects.toThrow('NYKNYC_API_KEY');
    await expect(source()).rejects.toThrow('NYKNYC_API_KEY');
    expect(state.log).toEqual([]);
  });
});

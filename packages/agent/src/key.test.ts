import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKeyFile, loadKey } from './key.ts';

const dirs: string[] = [];
async function dir(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'nyknyc-agent-key-'));
  dirs.push(made);
  return made;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const WALLET = '0x1111111111111111111111111111111111111111';

describe('the agent key file (spec §14.3, E3)', () => {
  it('is made with mode 0600 and never overwritten', async () => {
    const file = join(await dir(), 'agent.key.json');
    await createKeyFile(file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const first = await readFile(file, 'utf8');
    await expect(createKeyFile(file)).rejects.toThrow('never overwrites');
    expect(await readFile(file, 'utf8')).toBe(first);
    const key = await loadKey({ file });
    expect(key.privateKey).toMatch(/^0x[0-9a-f]{64}$/);
    expect(key.wallet).toBeNull();
  });

  it('pins the checked wallet next to the key, once', async () => {
    const file = join(await dir(), 'agent.key.json');
    await createKeyFile(file);
    const key = await loadKey({ file });
    expect(await key.pin(WALLET)).toBe('written');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const again = await loadKey({ file });
    expect(again.privateKey).toBe(key.privateKey);
    expect(again.wallet).toBe(WALLET);
    await expect(again.pin('0x2222222222222222222222222222222222222222')).rejects.toThrow(
      'already names another wallet',
    );
  });

  it('refuses a file other users can read, and never quotes the key in an error', async () => {
    const file = join(await dir(), 'agent.key.json');
    await createKeyFile(file);
    await chmod(file, 0o644);
    await expect(loadKey({ file })).rejects.toThrow('chmod 600');
    const secret = `0x${'ab'.repeat(31)}`; // 31 bytes: not a key
    await writeFile(file, JSON.stringify({ version: 1, privateKey: secret, wallet: null }), {
      mode: 0o600,
    });
    await chmod(file, 0o600);
    const error = await loadKey({ file }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain('abab');
  });

  it('a key file in a read-only directory: the pin comes from NYKNYC_AGENT_WALLET (AG9 S4)', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return; // root writes anywhere
    const folder = await dir();
    const file = join(folder, 'agent.key.json');
    await createKeyFile(file);
    await chmod(folder, 0o500);
    try {
      const key = await loadKey({ file });
      expect(await key.pin(WALLET)).toBe('unwritable');
      expect((await loadKey({ file, wallet: WALLET })).wallet).toBe(WALLET);
    } finally {
      await chmod(folder, 0o700);
    }
    // A file that already names a wallet must agree with the env.
    await (await loadKey({ file })).pin(WALLET);
    await expect(
      loadKey({ file, wallet: '0x2222222222222222222222222222222222222222' }),
    ).rejects.toThrow('another wallet than NYKNYC_AGENT_WALLET');
  });

  it('refuses a key file another user owns (AG9 S11)', async () => {
    if (process.getuid === undefined) return;
    const file = join(await dir(), 'agent.key.json');
    await createKeyFile(file);
    const real = process.getuid();
    const spy = vi.spyOn(process, 'getuid').mockReturnValue(real + 1);
    try {
      await expect(loadKey({ file })).rejects.toThrow('belongs to another user');
    } finally {
      spy.mockRestore();
    }
  });

  it('takes a key from the env, with an optional pinned wallet', async () => {
    const privateKey = `0x${'12'.repeat(32)}`;
    const key = await loadKey({ privateKey, wallet: WALLET });
    expect(key.wallet).toBe(WALLET);
    expect(await key.pin(WALLET)).toBe('env');
    const error = await loadKey({ privateKey: `${privateKey}00` }).catch((e: unknown) => e);
    expect(String(error)).toContain('NYKNYC_AGENT_KEY is not a private key');
    expect(String(error)).not.toContain('1212');
  });
});

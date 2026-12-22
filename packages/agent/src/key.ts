// The agent's key (spec §14.3, E3): made on the agent's machine, kept in a file the developer picks (mode 0600, never
// overwritten) or given in an env var. It never leaves this process: no API call, log line or error message carries it.
// The key file also remembers the agent wallet once its owner keys were checked (owner-check.ts), so later opens only
// compare addresses.
import { chmod, open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import type { Address, Hex } from 'viem';
import { getAddress, isAddress } from 'viem';
import { z } from 'zod';

const privateKey = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'a private key is 0x + 64 hex characters')
  .transform((value): Hex => `0x${value.slice(2).toLowerCase()}`);
const address = z
  .string()
  .refine((value) => isAddress(value, { strict: false }))
  .transform((value) => getAddress(value));

const keyFileSchema = z.strictObject({
  version: z.literal(1),
  privateKey,
  /** The agent wallet the SDK checked (owner keys included) the first time; null until then. */
  wallet: address.nullable(),
});
export type KeyFile = z.output<typeof keyFileSchema>;

/**
 * Where the key is: a file (the wallet is pinned there) or an env var (pin with NYKNYC_AGENT_WALLET). A key file in a
 * directory the SDK can't write (a mounted secret) takes its pin from NYKNYC_AGENT_WALLET too (AG9 S4).
 */
export type KeySource =
  | { readonly file: string; readonly wallet?: string | undefined }
  | { readonly privateKey: string; readonly wallet?: string | undefined };

export type LoadedKey = {
  readonly privateKey: Hex;
  /** The wallet checked earlier, or null. */
  readonly wallet: Address | null;
  /**
   * Remembers the checked wallet (file: written next to the key; env: nothing to write; `unwritable`: the file's
   * directory can't be written, so the caller says to set NYKNYC_AGENT_WALLET).
   */
  pin(wallet: Address): Promise<'written' | 'env' | 'unwritable'>;
};

/** Makes a new key file. Refuses an existing file: a key is never overwritten (the money in its wallet would go). */
export async function createKeyFile(file: string): Promise<void> {
  const content: KeyFile = { version: 1, privateKey: generatePrivateKey(), wallet: null };
  const handle = await open(file, 'wx', 0o600).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new Error(`${file} already exists; the SDK never overwrites a key file`);
    throw error;
  });
  try {
    await handle.writeFile(`${JSON.stringify(content, null, 2)}\n`);
  } finally {
    await handle.close();
  }
}

async function readKeyFile(file: string): Promise<KeyFile> {
  const info = await stat(file);
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
    throw new Error(`${file} can be read by other users of this machine: run chmod 600 on it`);
  // AG9 S11: a key file another user owns could be swapped for their own key (and wallet) at any time.
  const uid = process.getuid?.();
  if (uid !== undefined && info.uid !== uid)
    throw new Error(`${file} belongs to another user of this machine: refusing it`);
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not a NYKNYC agent key file`);
  }
  const parsed = keyFileSchema.safeParse(json);
  // The parse error could quote the key: name the file only.
  if (!parsed.success) throw new Error(`${file} is not a NYKNYC agent key file`);
  return parsed.data;
}

/** NYKNYC_AGENT_WALLET, checked; null when unset. */
function envWallet(value: string | undefined): Address | null {
  if (value === undefined || value === '') return null;
  const pinned = address.safeParse(value);
  if (!pinned.success) throw new Error('NYKNYC_AGENT_WALLET is not an address');
  return pinned.data;
}

const READ_ONLY = new Set(['EROFS', 'EACCES', 'EPERM']);
const readOnly = (error: unknown) =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  READ_ONLY.has(error.code);

export async function loadKey(source: KeySource): Promise<LoadedKey> {
  if ('file' in source) {
    const { file } = source;
    const content = await readKeyFile(file);
    const fromEnv = envWallet(source.wallet);
    if (content.wallet !== null && fromEnv !== null && content.wallet !== fromEnv)
      throw new Error(`${file} names another wallet than NYKNYC_AGENT_WALLET`);
    return {
      privateKey: content.privateKey,
      wallet: content.wallet ?? fromEnv,
      async pin(wallet) {
        const latest = await readKeyFile(file);
        if (latest.privateKey !== content.privateKey) throw new Error(`${file} changed meanwhile`);
        if (latest.wallet !== null && latest.wallet !== wallet)
          throw new Error(`${file} already names another wallet`);
        // Write a new file and rename it over the old one, so a crash never leaves half a key.
        const next = join(
          dirname(file),
          `.${String(process.pid)}.${String(Date.now())}.nyknyc-key`,
        );
        try {
          await writeFile(next, `${JSON.stringify({ ...latest, wallet }, null, 2)}\n`, {
            mode: 0o600,
            flag: 'wx',
          });
        } catch (error) {
          if (readOnly(error)) return 'unwritable';
          throw error;
        }
        await chmod(next, 0o600);
        await rename(next, file);
        return 'written';
      },
    };
  }
  const key = privateKey.safeParse(source.privateKey.trim());
  if (!key.success)
    throw new Error('NYKNYC_AGENT_KEY is not a private key (0x + 64 hex characters)');
  return {
    privateKey: key.data,
    wallet: envWallet(source.wallet),
    pin: () => Promise.resolve('env'),
  };
}

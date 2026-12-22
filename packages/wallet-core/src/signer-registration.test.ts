import { concat, hashTypedData, hexToBigInt, numberToHex, slice } from 'viem';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { ecdsaSigner } from './ecdsa-signer.ts';
import {
  NYKNYC_SIGNER_DOMAIN,
  signerRegistrationHash,
  verifySignerRegistration,
} from './signer-registration.ts';

const signer = ecdsaSigner('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const other = ecdsaSigner('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const account = '00000000-0000-4000-8000-000000000001';
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

describe('NyknycSigner registration (spec §14.2 step 6, §14.3)', () => {
  it('is EIP-712 NyknycSigner(purpose, account, signer) in the domain NYKNYC / 1, no chain', () => {
    expect(NYKNYC_SIGNER_DOMAIN).toEqual({ name: 'NYKNYC', version: '1' });
    expect(
      signerRegistrationHash({ purpose: 'first signer', account, signer: signer.address }),
    ).toBe(
      hashTypedData({
        domain: { name: 'NYKNYC', version: '1' },
        types: {
          NyknycSigner: [
            { name: 'purpose', type: 'string' },
            { name: 'account', type: 'string' },
            { name: 'signer', type: 'address' },
          ],
        },
        primaryType: 'NyknycSigner',
        message: { purpose: 'first signer', account, signer: signer.address },
      }),
    );
  });

  it('accepts the key own proof and nothing else', async () => {
    const proof = await signer.signRegistration({ purpose: 'first signer', account });
    const ok = { purpose: 'first signer', account, signer: signer.address } as const;
    expect(await verifySignerRegistration(ok, proof)).toBe(true);
    // another purpose, another account, another claimed signer
    expect(await verifySignerRegistration({ ...ok, purpose: 'agent signer' }, proof)).toBe(false);
    expect(
      await verifySignerRegistration(
        { ...ok, account: '00000000-0000-4000-8000-000000000002' },
        proof,
      ),
    ).toBe(false);
    expect(await verifySignerRegistration({ ...ok, signer: other.address }, proof)).toBe(false);
    // another key's proof
    expect(
      await verifySignerRegistration(
        ok,
        await other.signRegistration({ purpose: 'first signer', account }),
      ),
    ).toBe(false);
  });

  it('refuses malformed proofs: wrong length, high s, other v, an account that is not a UUID', async () => {
    const proof = await signer.signRegistration({ purpose: 'agent signer', account });
    const ok = { purpose: 'agent signer', account, signer: signer.address } as const;
    expect(await verifySignerRegistration(ok, slice(proof, 0, 64))).toBe(false);
    expect(await verifySignerRegistration(ok, concat([proof, '0x00']))).toBe(false);
    const s = hexToBigInt(slice(proof, 32, 64));
    const v = hexToBigInt(slice(proof, 64, 65));
    const highS: Hex = concat([
      slice(proof, 0, 32),
      numberToHex(N - s, { size: 32 }),
      numberToHex(v === 27n ? 28 : 27, { size: 1 }),
    ]);
    expect(await verifySignerRegistration(ok, highS)).toBe(false);
    expect(await verifySignerRegistration(ok, concat([slice(proof, 0, 64), '0x01']))).toBe(false);
    expect(await verifySignerRegistration({ ...ok, account: 'not-a-uuid' }, proof)).toBe(false);
    await expect(
      signer.signRegistration({ purpose: 'agent signer', account: 'x' }),
    ).rejects.toThrow();
  });
});

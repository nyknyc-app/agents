import {
  hashMessage,
  hexToBigInt,
  parseErc6492Signature,
  recoverAddress,
  size,
  slice,
  zeroAddress,
} from 'viem';
import type { Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeAbiParameters } from 'viem';
import { ecdsaSigner } from './ecdsa-signer.ts';
import { ecdsaGuardian } from './guardians.ts';
import { partnerMessageHash } from './messages.ts';
import { signerRegistrationHash } from './signer-registration.ts';
import { ECDSA_STUB_SIGNATURE, kernelWrappedHash, stubUserOpSignature } from './signatures.ts';
import { makePasskey } from './test-support/passkey.ts';
import { buildUserOp, userOpHash } from './user-op.ts';
import { createWallet } from './wallet.ts';

/** Anvil's first test key: public, a fixed input only. */
const KEY: Hex = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const signer = ecdsaSigner(KEY);
const phone = makePasskey('phone').guardian;
const deployment = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: signer.guardian });
const recipient = '0x00000000000000000000000000000000000b0B0b' as const;
const op = buildUserOp({
  wallet: { deployment, deployed: false },
  nonce: 0n,
  calls: [{ to: recipient, value: 1n, data: '0x' }],
});
const message = { kind: 'personal_sign', message: 'Sign in to openbook.example' } as const;

/** The one list entry of a validator signature: index (1 B) ‖ r ‖ s ‖ v. */
function entryOf(validatorSignature: Hex): Hex {
  const [list] = decodeAbiParameters([{ type: 'bytes[]' }], validatorSignature);
  expect(list.length).toBe(1);
  const [entry] = list;
  if (entry === undefined) throw new Error('no entry');
  return entry;
}

function expectLowS65(signature: Hex): void {
  expect(size(signature)).toBe(65);
  expect(hexToBigInt(slice(signature, 32, 64)) <= SECP256K1_N / 2n).toBe(true);
  expect([27, 28]).toContain(Number(hexToBigInt(slice(signature, 64, 65))));
}

describe('ecdsaSigner (spec §14, invariant E1)', () => {
  it('knows its address and guardian; exposes no key, no generic sign, nothing writable', () => {
    expect(signer.address).toBe(ADDRESS);
    expect(signer.guardian).toEqual(ecdsaGuardian(ADDRESS));
    expect(Object.keys(signer).sort()).toEqual([
      'address',
      'guardian',
      'signMessage',
      'signRegistration',
      'signUserOp',
    ]);
    expect(Object.isFrozen(signer)).toBe(true);
    expect(JSON.stringify(signer).toLowerCase()).not.toContain(KEY.slice(2));
  });

  it('refuses a private key that is not 32 bytes of hex', () => {
    expect(() => ecdsaSigner('0x1234')).toThrow();
    expect(() => ecdsaSigner(`0x${'00'.repeat(32)}`)).toThrow();
  });

  it('signs the userOp hash it computed, at its own index in the list it is given', async () => {
    const signed = await signer.signUserOp({
      op,
      chainId: 11155111,
      guardians: [phone, signer.guardian],
    });
    expect({ ...signed, signature: op.signature }).toEqual(op);
    const entry = entryOf(signed.signature);
    expect(slice(entry, 0, 1)).toBe('0x01');
    const signature = slice(entry, 1);
    expectLowS65(signature);
    expect(await recoverAddress({ hash: userOpHash(op, 11155111), signature })).toBe(ADDRESS);
  });

  it('refuses to sign for a list it is not in', async () => {
    await expect(signer.signUserOp({ op, chainId: 11155111, guardians: [phone] })).rejects.toThrow(
      /not an approver/,
    );
  });

  it('signs a partner message as ERC-1271 over Kernel wrapped hash (6492 before deployment)', async () => {
    const wrapped = kernelWrappedHash({
      wallet: deployment.address,
      chainId: 1,
      hash: partnerMessageHash(message),
    });
    const deployed = await signer.signMessage({
      wallet: { deployment, deployed: true },
      chainId: 1,
      message,
      guardians: [signer.guardian],
    });
    expect(slice(deployed, 0, 1)).toBe('0x00');
    const entry = entryOf(slice(deployed, 1));
    expect(await recoverAddress({ hash: wrapped, signature: slice(entry, 1) })).toBe(ADDRESS);

    const undeployed = await signer.signMessage({
      wallet: { deployment, deployed: false },
      chainId: 1,
      message,
      guardians: [signer.guardian],
    });
    const parsed = parseErc6492Signature(undeployed);
    expect(parsed.address).toBe(deployment.factory);
    expect(parsed.signature).toBe(deployed);
  });

  it('signs its own NyknycSigner registration', async () => {
    const account = '00000000-0000-4000-8000-000000000001';
    const proof = await signer.signRegistration({ purpose: 'first signer', account });
    expectLowS65(proof);
    const hash = signerRegistrationHash({ purpose: 'first signer', account, signer: ADDRESS });
    expect(await recoverAddress({ hash, signature: proof })).toBe(ADDRESS);
  });

  it('T5: no helper ever makes the personal_sign form of the hash it signs', async () => {
    const hash = userOpHash(op, 11155111);
    const opSignature = slice(
      entryOf(
        (await signer.signUserOp({ op, chainId: 11155111, guardians: [signer.guardian] }))
          .signature,
      ),
      1,
    );
    const wrapped = kernelWrappedHash({
      wallet: deployment.address,
      chainId: 1,
      hash: partnerMessageHash(message),
    });
    const messageSignature = slice(
      entryOf(
        slice(
          await signer.signMessage({
            wallet: { deployment, deployed: true },
            chainId: 1,
            message,
            guardians: [signer.guardian],
          }),
          1,
        ),
      ),
      1,
    );
    const account = '00000000-0000-4000-8000-000000000001';
    const registration = signerRegistrationHash({
      purpose: 'agent signer',
      account,
      signer: ADDRESS,
    });
    const proof = await signer.signRegistration({ purpose: 'agent signer', account });

    for (const [digest, signature] of [
      [hash, opSignature],
      [wrapped, messageSignature],
      [registration, proof],
    ] as const) {
      expect(await recoverAddress({ hash: digest, signature })).toBe(ADDRESS);
      // Over the EIP-191 form the same bytes recover to some other address: the key never signed it.
      expect(await recoverAddress({ hash: hashMessage({ raw: digest }), signature })).not.toBe(
        ADDRESS,
      );
    }
  });
});

describe('stub signatures for gas estimation', () => {
  it('the ECDSA stub recovers to a fixed throwaway address (a zero recovery reverts the validator: AA23)', async () => {
    expectLowS65(ECDSA_STUB_SIGNATURE);
    const recovered = await recoverAddress({
      hash: ('0x' + 'ab'.repeat(32)) as Hex,
      signature: ECDSA_STUB_SIGNATURE,
    });
    expect(recovered).not.toBe(zeroAddress);
  });

  it('picks the stub by the signing key kind and index', () => {
    expect(slice(entryOf(stubUserOpSignature('ecdsa', 2)), 0, 1)).toBe('0x02');
    expect(slice(entryOf(stubUserOpSignature('ecdsa', 2)), 1)).toBe(ECDSA_STUB_SIGNATURE);
    expect(size(entryOf(stubUserOpSignature('passkey', 0)))).toBeGreaterThan(65);
  });
});

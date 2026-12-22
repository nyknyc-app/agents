import { P256, WebAuthnP256 } from 'ox';
import { decodeAbiParameters, getAddress, size, slice, zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { decodeExecute } from './calls.ts';
import { STUB_USER_OP_SIGNATURE } from './signatures.ts';
import { getAssertion, makePasskey } from './test-support/passkey.ts';
import { applyGasQuote, buildUserOp, signUserOp, userOpHash, userOpToJson } from './user-op.ts';
import { createWallet } from './wallet.ts';

const phone = makePasskey('phone');
const deployment = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: phone.guardian });
const calls = [
  { to: getAddress('0x00000000000000000000000000000000000b0b0b'), value: 1n, data: '0x' as const },
];
const quote = {
  callGasLimit: '0x10000',
  verificationGasLimit: '0x60000',
  preVerificationGas: '0xc000',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x5f5e100',
  paymaster: '0x777777777777AeC03fd955926DbF81597e66834C',
  paymasterData: '0xabcd',
  paymasterVerificationGasLimit: '0x8000',
  paymasterPostOpGasLimit: '0x1000',
};

describe('userOps (spec §2)', () => {
  it('a first userOp carries the factory data; a later one does not', () => {
    const first = buildUserOp({ wallet: { deployment, deployed: false }, nonce: 0n, calls });
    expect(first.factory).toBe(deployment.factory);
    expect(first.factoryData).toBe(deployment.factoryData);
    expect(first.signature).toBe(STUB_USER_OP_SIGNATURE);
    expect(decodeExecute(first.callData)).toEqual(calls);
    const later = buildUserOp({ wallet: { deployment, deployed: true }, nonce: 7n, calls });
    expect(later.factory).toBeUndefined();
    expect(later.nonce).toBe(7n);
  });

  it('takes only gas and paymaster fields from the API quote', () => {
    const op = buildUserOp({ wallet: { deployment, deployed: true }, nonce: 0n, calls });
    const quoted = applyGasQuote(op, quote);
    expect(quoted.callData).toBe(op.callData);
    expect(quoted.maxFeePerGas).toBe(1_000_000_000n);
    expect(() => applyGasQuote(op, { ...quote, callData: '0x' })).toThrow();
    expect(() => applyGasQuote(op, { ...quote, sender: op.sender })).toThrow();
    expect(() => applyGasQuote(op, { ...quote, paymaster: op.sender })).toThrow(/own paymaster/);
  });

  it('refuses a quote without the NYKNYC paymaster (the wallet would pay gas in ETH)', () => {
    const op = buildUserOp({ wallet: { deployment, deployed: true }, nonce: 0n, calls });
    const noPaymaster = Object.fromEntries(
      Object.entries(quote).filter(([key]) => key !== 'paymaster'),
    );
    expect(() => applyGasQuote(op, noPaymaster)).toThrow();
    expect(() => applyGasQuote(op, { ...quote, maxFeePerGas: '-1' })).toThrow();
  });

  it('refuses the zero address as paymaster: EntryPoint v0.7 then takes the gas from the wallet (AG9 S1)', () => {
    const op = buildUserOp({ wallet: { deployment, deployed: true }, nonce: 0n, calls });
    expect(() => applyGasQuote(op, { ...quote, paymaster: zeroAddress })).toThrow(/no paymaster/);
  });

  it('asks the passkey once, for the hash it computed itself, and the signature verifies', async () => {
    const op = applyGasQuote(
      buildUserOp({ wallet: { deployment, deployed: false }, nonce: 0n, calls }),
      quote,
    );
    const challenges: string[] = [];
    const sign = getAssertion(phone);
    const signed = await signUserOp({
      op,
      chainId: 11155111,
      guardianIndex: 0,
      getAssertion: (challenge) => {
        challenges.push(challenge);
        return sign(challenge);
      },
    });
    const hash = userOpHash(op, 11155111);
    expect(challenges).toEqual([hash]);
    expect(userOpHash(signed, 11155111)).toBe(hash); // the signature is not part of the hash

    const [[entry]] = decodeAbiParameters([{ type: 'bytes[]' }], signed.signature);
    expect(entry !== undefined && slice(entry, 0, 1)).toBe('0x00');
    if (entry === undefined) return;
    const [authenticatorData, clientDataJSON, , r, s] = decodeAbiParameters(
      [
        { type: 'bytes' },
        { type: 'string' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'bool' },
      ],
      slice(entry, 1, size(entry)),
    );
    expect(
      WebAuthnP256.verify({
        challenge: hash,
        publicKey: P256.getPublicKey({ privateKey: phone.privateKey }),
        signature: { r, s },
        metadata: {
          authenticatorData,
          clientDataJSON,
          challengeIndex: 23,
          typeIndex: 1,
          userVerificationRequired: true,
        },
      }),
    ).toBe(true);
  });

  it('the hash depends on the chain (no cross-chain replay, T11)', () => {
    const op = buildUserOp({ wallet: { deployment, deployed: true }, nonce: 0n, calls });
    expect(userOpHash(op, 1)).not.toBe(userOpHash(op, 8453));
  });
});

describe('userOpToJson', () => {
  it('writes quantities as hex and leaves out the fields a userOp does not have', () => {
    const json = userOpToJson({
      sender: '0x1111111111111111111111111111111111111111',
      nonce: 5n,
      callData: '0xabcd',
      callGasLimit: 0n,
      verificationGasLimit: 16n,
      preVerificationGas: 1n,
      maxFeePerGas: 255n,
      maxPriorityFeePerGas: 0n,
      signature: '0x',
    });
    expect(json).toEqual({
      sender: '0x1111111111111111111111111111111111111111',
      nonce: '0x5',
      callData: '0xabcd',
      callGasLimit: '0x0',
      verificationGasLimit: '0x10',
      preVerificationGas: '0x1',
      maxFeePerGas: '0xff',
      maxPriorityFeePerGas: '0x0',
      signature: '0x',
    });
  });
});

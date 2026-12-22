import { hashMessage, parseErc6492Signature } from 'viem';
import { describe, expect, it } from 'vitest';
import { partnerMessageHash, signPartnerMessage } from './messages.ts';
import { kernelWrappedHash } from './signatures.ts';
import { getAssertion, makePasskey } from './test-support/passkey.ts';
import { createWallet } from './wallet.ts';

const phone = makePasskey('phone');
const deployment = createWallet({ accountId: 1n, walletIndex: 0, firstPasskey: phone.guardian });
const message = { kind: 'personal_sign', message: 'Sign in to openbook.example' } as const;

describe('partner messages (spec §3)', () => {
  it('signs Kernel wrapped hash of the EIP-191 hash, as ERC-1271 when deployed', async () => {
    let challenge = '';
    const sign = getAssertion(phone);
    const signature = await signPartnerMessage({
      wallet: { deployment, deployed: true },
      chainId: 1,
      message,
      guardianIndex: 0,
      getAssertion: (c) => {
        challenge = c;
        return sign(c);
      },
    });
    expect(partnerMessageHash(message)).toBe(hashMessage('Sign in to openbook.example'));
    expect(challenge).toBe(
      kernelWrappedHash({
        wallet: deployment.address,
        chainId: 1,
        hash: hashMessage(message.message),
      }),
    );
    expect(signature.startsWith('0x00')).toBe(true);
    expect(signature.endsWith('6492'.repeat(16))).toBe(false);
  });

  it('wraps in ERC-6492 with the original factory data when the wallet is not deployed on that chain', async () => {
    const signature = await signPartnerMessage({
      wallet: { deployment, deployed: false },
      chainId: 8453,
      message,
      guardianIndex: 0,
      getAssertion: getAssertion(phone),
    });
    const parsed = parseErc6492Signature(signature);
    expect(parsed.address).toBe(deployment.factory);
    expect(parsed.data?.toLowerCase()).toBe(deployment.factoryData.toLowerCase());
    expect(parsed.signature.startsWith('0x00')).toBe(true);
  });
});

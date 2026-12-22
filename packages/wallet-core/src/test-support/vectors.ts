// Byte vectors shared with Solidity: `contracts/test/fixtures/wallet-vectors.json`. `vectors.test.ts` checks that
// wallet-core still produces them; `contracts/test/WalletVectors.t.sol` checks that the fork tests' reference
// (`WalletEncoding.sol`, `Passkey.sol`, EntryPoint v0.7's hash) produces the same bytes. The fork tests proved those
// bytes on 5 chains. Regenerate only on purpose: `pnpm --filter @nyknyc/wallet-core vectors`, then rerun
// `just test` and `just fork-test`.
import { keccak256, numberToHex, parseEther, stringToHex } from 'viem';
import type { Address, Hex } from 'viem';
import { toPackedUserOperation } from 'viem/account-abstraction';
import { privateKeyToAddress } from 'viem/accounts';
import { renewCall } from '../approvers.ts';
import {
  approveRecoveryCall,
  backupWordsPrivateKey,
  backupWordsSetupCalls,
  helperAddress,
  helperFactoryData,
  helperInitializeCall,
  proposalHash,
  removeWordsCall,
  vetoRecoveryCall,
  wordsNonceKey,
  wordsRecoveryCallData,
} from '../backup-words.ts';
import { encodeExecute } from '../calls.ts';
import { encodeGuardian } from '../guardians.ts';
import { GUARDIAN_WEIGHT } from '../invariants.ts';
import { encodePasskeySignature } from '../passkey-signature.ts';
import {
  erc1271Signature,
  erc6492Signature,
  kernelWrappedHash,
  validatorSignature,
} from '../signatures.ts';
import { userOpHash } from '../user-op.ts';
import type { UserOp } from '../user-op.ts';
import { createAgentWallet } from '../agent-wallet.ts';
import { ecdsaSigner } from '../ecdsa-signer.ts';
import { partnerMessageChallenge } from '../messages.ts';
import { signerRegistrationHash } from '../signer-registration.ts';
import { createWallet, kernelInitializeCall } from '../wallet.ts';
import { createWordsWallet, wordsWalletSigner } from '../words-wallet.ts';
import { assert, makePasskey } from './passkey.ts';

/** Same constants as the fork tests (KernelForkTest.SALT = salt of account 1, wallet 0). */
const ACCOUNT_ID = 1n;
const RECIPIENT: Address = '0x00000000000000000000000000000000000b0b0b';
const TOKEN: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const MESSAGE_HASH = keccak256(stringToHex('Sign in to openbook.example'));
const SEPOLIA = 11155111;
/** The public Foundry/Hardhat test phrase (its key is known to everyone): a fixed input for the words vectors. */
const BACKUP_WORDS = 'test test test test test test test test test test test junk';
/** An agent id (UUID value) and the account id string the registration vectors use. */
const AGENT_ID = 0x0000000000004000800000000000000an;
const ACCOUNT_UUID = '00000000-0000-4000-8000-000000000001';
/** The same phrase's key at m/44'/60'/0'/0/1 (Anvil's second account): the agent key of the vectors. */
const AGENT_KEY: Hex = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

export async function buildVectors() {
  const phone = makePasskey('phone');
  const laptop = makePasskey('laptop');
  const wallet = createWallet({
    accountId: ACCOUNT_ID,
    walletIndex: 0,
    firstPasskey: phone.guardian,
  });

  const wordsAddress = privateKeyToAddress(backupWordsPrivateKey(BACKUP_WORDS));
  const helper = helperAddress(wordsAddress, wallet.address);
  const wordsRecovery = wordsRecoveryCallData([laptop.guardian]);
  const wordsNonce = wordsNonceKey() << 64n;
  const wordsProposal = proposalHash({
    wallet: wallet.address,
    callData: wordsRecovery,
    nonce: wordsNonce,
  });

  const single = { to: RECIPIENT, value: parseEther('0.1'), data: '0x' as Hex };
  const batch = [
    { to: TOKEN, value: 0n, data: '0x095ea7b3' as Hex },
    { to: RECIPIENT, value: 1n, data: '0xdeadbeef' as Hex },
  ];

  const op: UserOp = {
    sender: wallet.address,
    nonce: 0n,
    factory: wallet.factory,
    factoryData: wallet.factoryData,
    callData: encodeExecute([single]),
    callGasLimit: 1_000_000n,
    verificationGasLimit: 2_000_000n,
    preVerificationGas: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    paymaster: '0x000000000000000000000000000000000000fa11',
    paymasterVerificationGasLimit: 300_000n,
    paymasterPostOpGasLimit: 50_000n,
    paymasterData: '0x1234',
    signature: '0x',
  };
  const packed = toPackedUserOperation(op);
  const hash = userOpHash(op, SEPOLIA);
  const assertion = assert(phone, hash);
  const passkeySignature = encodePasskeySignature(assertion, hash);

  const wrapped = kernelWrappedHash({ wallet: wallet.address, chainId: 1, hash: MESSAGE_HASH });
  const messageAssertion = assert(phone, wrapped);
  const messageSignature = erc1271Signature(
    validatorSignature(0, encodePasskeySignature(messageAssertion, wrapped)),
  );

  // Wallets with an ECDSA first signer (spec §14): a words wallet and an agent wallet.
  const words = wordsWalletSigner(BACKUP_WORDS);
  const wordsWallet = createWordsWallet({
    accountId: ACCOUNT_ID,
    walletIndex: 0,
    signer: words.address,
  });
  const wordsOp: UserOp = {
    ...op,
    sender: wordsWallet.address,
    factory: wordsWallet.factory,
    factoryData: wordsWallet.factoryData,
  };
  const wordsSigned = await words.signUserOp({
    op: wordsOp,
    chainId: SEPOLIA,
    guardians: wordsWallet.initialGuardians,
  });
  const wordsMessage = { kind: 'personal_sign', message: 'Sign in to openbook.example' } as const;
  const agent = ecdsaSigner(AGENT_KEY);
  const agentWallet = createAgentWallet({
    agentId: AGENT_ID,
    agentSigner: agent.address,
    ownerGuardians: [phone.guardian],
  });

  return {
    passkeys: [phone, laptop].map((p) => ({
      label: p.label,
      x: numberToHex(p.guardian.x, { size: 32 }),
      y: numberToHex(p.guardian.y, { size: 32 }),
      authenticatorIdHash: p.guardian.authenticatorIdHash,
      guardian: encodeGuardian({ guardian: p.guardian, weight: GUARDIAN_WEIGHT }),
    })),
    wallet: {
      accountId: numberToHex(ACCOUNT_ID, { size: 32 }),
      salt: wallet.salt,
      initializeCall: kernelInitializeCall([phone.guardian]),
      factory: wallet.factory,
      factoryData: wallet.factoryData,
      address: wallet.address,
    },
    calls: {
      singleTo: single.to,
      singleValue: numberToHex(single.value, { size: 32 }),
      singleCallData: encodeExecute([single]),
      batchCallData: encodeExecute(batch),
      renewPhoneLaptop: renewCall([phone.guardian, laptop.guardian]).data,
    },
    backupWords: {
      words: BACKUP_WORDS,
      wordsAddress,
      helper,
      helperInitializeCall: helperInitializeCall(wordsAddress),
      helperFactoryData: helperFactoryData(wordsAddress, wallet.address),
      setupCallData: encodeExecute(backupWordsSetupCalls(wallet.address, helper)),
      nonceKey: numberToHex(wordsNonceKey(), { size: 32 }),
      recoveryCallDataLaptop: wordsRecovery,
      proposalHashLaptop: wordsProposal,
      approveCallData: encodeExecute([approveRecoveryCall(wordsProposal, wallet.address)]),
      vetoCallData: encodeExecute([vetoRecoveryCall(wordsProposal)]),
      removeCallData: removeWordsCall(wallet.address).data,
    },
    userOp: {
      sender: packed.sender,
      nonce: numberToHex(packed.nonce, { size: 32 }),
      initCode: packed.initCode,
      callData: packed.callData,
      accountGasLimits: packed.accountGasLimits,
      preVerificationGas: numberToHex(packed.preVerificationGas, { size: 32 }),
      gasFees: packed.gasFees,
      paymasterAndData: packed.paymasterAndData,
      chainId: numberToHex(SEPOLIA, { size: 32 }),
      hash,
      authenticatorData: assertion.authenticatorData,
      clientDataJSON: assertion.clientDataJSON,
      r: `0x${assertion.signature.slice(2, 66)}`,
      s: `0x${assertion.signature.slice(66, 130)}`,
      passkeySignature,
      signature: validatorSignature(0, passkeySignature),
    },
    ecdsa: {
      words: BACKUP_WORDS,
      wordsAddress: words.address,
      wordsGuardian: encodeGuardian({ guardian: words.guardian, weight: GUARDIAN_WEIGHT }),
      wordsWalletSalt: wordsWallet.salt,
      wordsWalletInitializeCall: kernelInitializeCall(wordsWallet.initialGuardians),
      wordsWalletFactoryData: wordsWallet.factoryData,
      wordsWalletAddress: wordsWallet.address,
      wordsUserOpHash: userOpHash(wordsOp, SEPOLIA),
      wordsUserOpSignature: wordsSigned.signature,
      wordsMessageWrapped: partnerMessageChallenge(wordsWallet.address, 1, wordsMessage),
      wordsErc1271: await words.signMessage({
        wallet: { deployment: wordsWallet, deployed: true },
        chainId: 1,
        message: wordsMessage,
        guardians: wordsWallet.initialGuardians,
      }),
      accountId: ACCOUNT_UUID,
      firstSignerHash: signerRegistrationHash({
        purpose: 'first signer',
        account: ACCOUNT_UUID,
        signer: words.address,
      }),
      firstSignerProof: await words.signRegistration({
        purpose: 'first signer',
        account: ACCOUNT_UUID,
      }),
      agentId: numberToHex(AGENT_ID, { size: 32 }),
      agentAddress: agent.address,
      agentWalletSalt: agentWallet.salt,
      agentWalletInitializeCall: kernelInitializeCall(agentWallet.initialGuardians),
      agentWalletAddress: agentWallet.address,
    },
    message: {
      hash: MESSAGE_HASH,
      chainId: numberToHex(1, { size: 32 }),
      wrapped,
      erc1271: messageSignature,
      erc6492: erc6492Signature({
        factory: wallet.factory,
        factoryData: wallet.factoryData,
        signature: messageSignature,
      }),
    },
  };
}

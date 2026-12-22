// Vectors shared with the Python SDK (AG8, packages/python): `packages/python/tests/fixtures/agent-vectors.json`.
// `agent-vectors.test.ts` checks that wallet-core still produces them; packages/python's `tests/test_vectors.py` checks
// that the Python code computes every byte the same: keys, ABI encoding, EIP-712 hashes, the agent wallet (salt,
// init data, address), userOp hashes and the agent key's signatures (RFC 6979: viem's and OpenSSL's deterministic
// signatures are the same bytes), Kernel's wrapped 1271 hash, 1271 / 6492 signatures, the registration proof, and which
// calls `agentCallRefusal` refuses and which typed data `decodeTypedMessage` warns about. Regenerate only on purpose:
// `pnpm --filter @nyknyc/wallet-core agent-vectors`, then rerun both test suites.
import {
  encodeAbiParameters,
  encodeFunctionData,
  hashTypedData,
  numberToHex,
  parseEther,
  toFunctionSelector,
} from 'viem';
import type { Abi, AbiParameter, Address, Hex, TypedDataDefinition } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import { renewCall } from '../approvers.ts';
import { agentCallRefusal, createAgentWallet } from '../agent-wallet.ts';
import { agentRecipientRefusal, RECIPIENT_ABI } from '../agent-recipients.ts';
import { encodeExecute } from '../calls.ts';
import type { Call } from '../calls.ts';
import {
  ENTRY_POINT as ENTRY_POINT_ADDRESS,
  FACTORY_STAKER,
  KERNEL_FACTORY,
  KERNEL_PROXY_INIT_CODE_HASH,
  RECOVERY_ACTION as RECOVERY_ACTION_ADDRESS,
  WEIGHTED_ECDSA_VALIDATOR as WEIGHTED_ECDSA_VALIDATOR_ADDRESS,
  WEIGHTED_VALIDATOR as WEIGHTED_VALIDATOR_ADDRESS,
} from '../addresses.ts';
import { CHAINS, chainById } from '../chains.ts';
import { PERMIT2, decodeTypedMessage } from '../decode-message.ts';
import { ecdsaSigner } from '../ecdsa-signer.ts';
import { ecdsaGuardian } from '../guardians.ts';
import type { Guardian } from '../guardians.ts';
import { partnerMessageChallenge, partnerMessageHash } from '../messages.ts';
import type { PartnerMessage } from '../messages.ts';
import {
  AGENT_SALT_DOMAIN,
  GUARDIAN_THRESHOLD,
  GUARDIAN_WEIGHT,
  MAX_GUARDIANS,
} from '../invariants.ts';
import { accountIdToUint } from '../salt.ts';
import { signerRegistrationHash } from '../signer-registration.ts';
import { userOpHash, userOpToJson } from '../user-op.ts';
import { encodeValidatorData } from '../validator-data.ts';
import { kernelInitializeCall } from '../wallet.ts';
import type { UserOp } from '../user-op.ts';
import { ZENLAND_FACTORIES, zenlandFactoryAbi } from '../zenland.ts';
import { makePasskey } from './passkey.ts';

/** Anvil's well-known test keys (public: never hold anything with them). */
const KEYS: readonly Hex[] = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
];
const AGENT_KEY = KEYS[1] ?? '0x';
const AGENT_ID = '0b5e0f7a-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
const SEPOLIA = 11_155_111;
const BASE_SEPOLIA = 84_532;
const RECIPIENT: Address = '0x00000000000000000000000000000000000b0b0b';
const USDC_SEPOLIA: Address = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const ENTRY_POINT: Address = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
const WEIGHTED_VALIDATOR: Address = '0x144F02c15a8CB2E01D35bf2af8e9eFD96401e44b';
const WEIGHTED_ECDSA_VALIDATOR: Address = '0xeD89244160CfE273800B58b1B534031699dFeEEE';
const RECOVERY_ACTION: Address = '0xe884C2868CC82c16177eC73a93f7D9E6F3A5DC6E';

/** JSON with bigints as decimal strings (the Python side takes an int or a decimal string for every integer). */
function json(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

function guardianJson(guardian: Guardian) {
  return guardian.type === 'ecdsa'
    ? { type: 'ecdsa', address: guardian.address }
    : {
        type: 'passkey',
        x: numberToHex(guardian.x, { size: 32 }),
        y: numberToHex(guardian.y, { size: 32 }),
        authenticatorIdHash: guardian.authenticatorIdHash,
      };
}

const ABI_CASES: readonly { types: readonly AbiParameter[]; values: readonly unknown[] }[] = [
  { types: [{ type: 'uint256' }], values: [0n] },
  { types: [{ type: 'uint8' }, { type: 'int256' }, { type: 'int8' }], values: [255n, -1n, -128n] },
  { types: [{ type: 'address' }, { type: 'bool' }], values: [RECIPIENT, true] },
  {
    types: [{ type: 'bytes32' }, { type: 'bytes4' }],
    values: [`0x${'ab'.repeat(32)}`, '0xdeadbeef'],
  },
  { types: [{ type: 'bytes' }, { type: 'string' }], values: ['0x0102030405', 'héllo, NYKNYC'] },
  { types: [{ type: 'bytes' }], values: [`0x${'11'.repeat(33)}`] },
  { types: [{ type: 'string' }], values: [''] },
  { types: [{ type: 'uint256[]' }], values: [[1n, 2n, 3n]] },
  { types: [{ type: 'string[]' }], values: [['a', 'bc', '']] },
  { types: [{ type: 'address[2]' }], values: [[RECIPIENT, USDC_SEPOLIA]] },
  { types: [{ type: 'bytes[2]' }], values: [['0x01', '0x0203']] },
  { types: [{ type: 'uint24[][]' }], values: [[[1n], [], [2n, 3n]]] },
  {
    types: [
      {
        type: 'tuple',
        components: [
          { name: 'target', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'callData', type: 'bytes' },
        ],
      },
    ],
    values: [{ target: RECIPIENT, value: 7n, callData: '0xdeadbeef' }],
  },
  {
    types: [
      {
        type: 'tuple[]',
        components: [
          { name: 'a', type: 'uint256' },
          {
            name: 'b',
            type: 'tuple',
            components: [
              { name: 'c', type: 'string' },
              { name: 'd', type: 'bool[]' },
            ],
          },
        ],
      },
      { type: 'uint256' },
    ],
    values: [
      [
        { a: 1n, b: { c: 'x', d: [true, false] } },
        { a: 2n, b: { c: '', d: [] } },
      ],
      42n,
    ],
  },
  {
    types: [{ type: 'tuple[2]', components: [{ type: 'uint8' }, { type: 'bytes2' }] }],
    values: [
      [
        [1n, '0x0102'],
        [2n, '0x0304'],
      ],
    ],
  },
];

const FUNCTION_CASES: readonly { abi: Abi; functionName: string; args: readonly unknown[] }[] = [
  {
    abi: [
      {
        type: 'function',
        name: 'approve',
        stateMutability: 'nonpayable',
        inputs: [
          { name: 'spender', type: 'address' },
          { name: 'amount', type: 'uint256' },
        ],
        outputs: [{ type: 'bool' }],
      },
    ],
    functionName: 'approve',
    args: [RECIPIENT, 1_000_000n],
  },
  {
    abi: [
      { type: 'function', name: 'ping', stateMutability: 'nonpayable', inputs: [], outputs: [] },
    ],
    functionName: 'ping',
    args: [],
  },
  {
    abi: [
      {
        type: 'function',
        name: 'register',
        stateMutability: 'payable',
        inputs: [
          { name: 'name', type: 'string' },
          {
            name: 'info',
            type: 'tuple',
            components: [
              { name: 'owner', type: 'address' },
              { name: 'tags', type: 'bytes32[]' },
            ],
          },
        ],
        outputs: [],
      },
    ],
    functionName: 'register',
    args: ['agent.eth', { owner: RECIPIENT, tags: [`0x${'01'.repeat(32)}`] }],
  },
];

const MAIL: TypedDataDefinition = {
  domain: {
    name: 'Ether Mail',
    version: '1',
    chainId: 1,
    verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC',
  },
  types: {
    Person: [
      { name: 'name', type: 'string' },
      { name: 'wallet', type: 'address' },
    ],
    Mail: [
      { name: 'from', type: 'Person' },
      { name: 'to', type: 'Person' },
      { name: 'contents', type: 'string' },
    ],
  },
  primaryType: 'Mail',
  message: {
    from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' },
    to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' },
    contents: 'Hello, Bob!',
  },
};

const TYPED_CASES: readonly TypedDataDefinition[] = [
  MAIL,
  {
    domain: { name: 'Arrays', chainId: SEPOLIA, salt: `0x${'0f'.repeat(32)}` },
    types: {
      Item: [
        { name: 'id', type: 'uint256' },
        { name: 'delta', type: 'int16' },
        { name: 'blob', type: 'bytes' },
        { name: 'tag', type: 'bytes3' },
      ],
      Basket: [
        { name: 'items', type: 'Item[]' },
        { name: 'names', type: 'string[]' },
        { name: 'grid', type: 'uint8[2][]' },
        { name: 'ok', type: 'bool' },
      ],
    },
    primaryType: 'Basket',
    message: {
      items: [
        { id: 1n, delta: -5n, blob: '0x', tag: '0xabcdef' },
        { id: 2n ** 200n, delta: 300n, blob: '0xdeadbeef', tag: '0x000001' },
      ],
      names: ['x', ''],
      grid: [
        [1n, 2n],
        [3n, 4n],
      ],
      ok: false,
    },
  },
  {
    domain: { version: '2', verifyingContract: RECIPIENT },
    types: {
      // Types listed out of order, and one the primary type doesn't use (ignored by the hash).
      Z: [{ name: 'a', type: 'A' }],
      A: [{ name: 'b', type: 'B[]' }],
      B: [{ name: 'n', type: 'uint256' }],
      Unused: [{ name: 'q', type: 'uint256' }],
    },
    primaryType: 'Z',
    message: { a: { b: [{ n: 1n }, { n: 2n }] } },
  },
  {
    domain: {},
    types: { Note: [{ name: 'text', type: 'string' }] },
    primaryType: 'Note',
    message: { text: 'no domain fields at all' },
  },
  {
    // AG9 S8: viem keeps a domain field that is present but empty ('' is not null).
    domain: { name: '', version: '', chainId: SEPOLIA },
    types: { Note: [{ name: 'text', type: 'string' }] },
    primaryType: 'Note',
    message: { text: 'empty name and version' },
  },
];

/** Typed data and what wallet-core's decoder warns about on Sepolia (the SDK refuses on these warnings, §14.4). */
const TYPED_CHECK_CASES: readonly TypedDataDefinition[] = [
  // AG9 S6: orders and meta-transactions that act in the wallet's name.
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: { Maker: [{ name: 'nonce', type: 'uint256' }] },
    primaryType: 'Maker',
    message: { nonce: 1n },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: { SafeTx: [{ name: 'nonce', type: 'uint256' }] },
    primaryType: 'SafeTx',
    message: { nonce: 1n },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: { ForwardRequest: [{ name: 'nonce', type: 'uint256' }] },
    primaryType: 'ForwardRequest',
    message: { nonce: 1n },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: { MetaTransaction: [{ name: 'nonce', type: 'uint256' }] },
    primaryType: 'MetaTransaction',
    message: { nonce: 1n },
  },
  { ...MAIL, domain: { ...MAIL.domain, chainId: SEPOLIA } },
  MAIL,
  {
    domain: { name: 'USD Coin', version: '2', chainId: SEPOLIA, verifyingContract: USDC_SEPOLIA },
    types: { Note: [{ name: 'text', type: 'string' }] },
    primaryType: 'Note',
    message: { text: 'a stablecoin domain' },
  },
  {
    domain: {
      name: 'Permit2',
      chainId: SEPOLIA,
      verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
    },
    types: { Note: [{ name: 'text', type: 'string' }] },
    primaryType: 'Note',
    message: { text: 'Permit2 domain' },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: { SellOrder: [{ name: 'price', type: 'uint256' }] },
    primaryType: 'SellOrder',
    message: { price: 1n },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: {
      Note: [{ name: 'inner', type: 'Inner' }],
      Inner: [{ name: 'operator', type: 'address' }],
    },
    primaryType: 'Note',
    message: { inner: { operator: RECIPIENT } },
  },
  {
    domain: { name: 'Shop', chainId: SEPOLIA },
    types: {
      Note: [{ name: 'x', type: 'uint256' }],
      TransferWithAuthorization: [{ name: 'y', type: 'uint256' }],
    },
    primaryType: 'Note',
    message: { x: 1n },
  },
  {
    domain: { name: 'Shop', chainId: BASE_SEPOLIA },
    types: { Note: [{ name: 'spenderish', type: 'uint256' }] },
    primaryType: 'Note',
    message: { spenderish: 1n },
  },
];

export async function buildAgentVectors() {
  const phone = makePasskey('phone');
  const ownerKey = privateKeyToAddress(KEYS[2] ?? '0x');
  const ownerKeys: Guardian[] = [phone.guardian, ecdsaGuardian(ownerKey)];
  const agent = ecdsaSigner(AGENT_KEY);
  const wallet = createAgentWallet({
    agentId: accountIdToUint(AGENT_ID),
    agentSigner: agent.address,
    ownerGuardians: ownerKeys,
  });
  const guardians = wallet.initialGuardians;

  const gas = {
    callGasLimit: 150_000n,
    verificationGasLimit: 400_000n,
    preVerificationGas: 60_000n,
    maxFeePerGas: 3_000_000_000n,
    maxPriorityFeePerGas: 1_500_000_000n,
    paymaster: '0x777777777777AeC03fd955926DbF81597e66834C' as Address,
    paymasterData: `0x01${'00'.repeat(12)}${'ab'.repeat(65)}` as Hex,
    paymasterVerificationGasLimit: 45_000n,
    paymasterPostOpGasLimit: 1n,
  };
  const transfer: Call = {
    to: USDC_SEPOLIA,
    value: 0n,
    data: encodeFunctionData({
      abi: [
        {
          type: 'function',
          name: 'transfer',
          stateMutability: 'nonpayable',
          inputs: [
            { name: 'to', type: 'address' },
            { name: 'amount', type: 'uint256' },
          ],
          outputs: [{ type: 'bool' }],
        },
      ],
      functionName: 'transfer',
      args: [RECIPIENT, 2_500_000n],
    }),
  };
  const opCases: { chainId: number; deployed: boolean; nonce: bigint; calls: Call[] }[] = [
    {
      chainId: SEPOLIA,
      deployed: false,
      nonce: 0n,
      calls: [{ to: RECIPIENT, value: parseEther('0.01'), data: '0x' }],
    },
    {
      chainId: BASE_SEPOLIA,
      deployed: true,
      nonce: 7n,
      calls: [transfer, { to: RECIPIENT, value: 1n, data: '0xdeadbeef' }],
    },
  ];
  const userOps = await Promise.all(
    opCases.map(async (c) => {
      const op: UserOp = {
        sender: wallet.address,
        nonce: c.nonce,
        ...(c.deployed ? {} : { factory: wallet.factory, factoryData: wallet.factoryData }),
        callData: encodeExecute(c.calls),
        ...gas,
        signature: '0x',
      };
      const signed = await agent.signUserOp({ op, chainId: c.chainId, guardians });
      return {
        chainId: c.chainId,
        deployed: c.deployed,
        nonce: c.nonce,
        calls: c.calls,
        callData: op.callData,
        quote: gas,
        hash: userOpHash(op, c.chainId),
        signed: userOpToJson(signed),
      };
    }),
  );

  const messages: PartnerMessage[] = [
    { kind: 'personal_sign', message: 'Sign in to openbook.example' },
    { kind: 'personal_sign', message: { raw: '0x00ff10' } },
    { kind: 'personal_sign', message: { raw: `0x${'42'.repeat(32)}` } },
    { kind: 'typed_data', typedData: MAIL },
  ];
  const messageVectors = await Promise.all(
    messages.flatMap((message) =>
      [true, false].map(async (deployed) => ({
        chainId: SEPOLIA,
        deployed,
        ...(message.kind === 'personal_sign'
          ? { message: message.message }
          : { typedData: message.typedData }),
        hash: partnerMessageHash(message),
        challenge: partnerMessageChallenge(wallet.address, SEPOLIA, message),
        signature: await agent.signMessage({
          wallet: { deployment: wallet, deployed },
          chainId: SEPOLIA,
          message,
          guardians,
        }),
      })),
    ),
  );

  const sepolia = chainById(SEPOLIA);
  const zenland = ZENLAND_FACTORIES.get(SEPOLIA) ?? RECIPIENT;
  const permitCall = encodeFunctionData({
    abi: zenlandFactoryAbi,
    functionName: 'acceptOfferWithPermit',
    args: [
      {
        seller: RECIPIENT,
        buyer: RECIPIENT,
        token: USDC_SEPOLIA,
        amount: 1n,
        agent: RECIPIENT,
        agentAssignmentFeeBps: 0n,
        agentDisputeFeeBps: 0n,
        buyerProtectionTime: 0n,
        termsHash: `0x${'00'.repeat(32)}`,
        title: 't',
        salt: `0x${'00'.repeat(32)}`,
        validUntil: 0n,
        version: 2n,
        openMarket: false,
      },
      '0x',
      { deadline: 0n, v: 27, r: `0x${'00'.repeat(32)}`, s: `0x${'00'.repeat(32)}` },
    ],
  });
  const refusalCases: { what: string; calls: Call[] }[] = [
    { what: 'no calls', calls: [] },
    { what: 'ETH to someone', calls: [{ to: RECIPIENT, value: 1n, data: '0x' }] },
    { what: 'USDC transfer', calls: [transfer] },
    { what: 'unknown contract call', calls: [{ to: RECIPIENT, value: 0n, data: '0x12345678' }] },
    { what: 'renew on the validator', calls: [renewCall([ecdsaGuardian(agent.address)])] },
    {
      what: 'anything to the validator',
      calls: [{ to: WEIGHTED_VALIDATOR, value: 0n, data: '0x' }],
    },
    {
      what: 'the words validator',
      calls: [{ to: WEIGHTED_ECDSA_VALIDATOR, value: 0n, data: '0x12345678' }],
    },
    { what: 'RecoveryAction', calls: [{ to: RECOVERY_ACTION, value: 0n, data: '0x' }] },
    { what: 'the EntryPoint', calls: [{ to: ENTRY_POINT, value: 1n, data: '0x' }] },
    { what: 'the wallet itself', calls: [{ to: wallet.address, value: 0n, data: '0x' }] },
    { what: 'ETH to the wallet itself', calls: [{ to: wallet.address, value: 5n, data: '0x' }] },
    {
      what: 'a Zenland permit path',
      calls: [{ to: zenland, value: 0n, data: permitCall }],
    },
    {
      what: 'a fine call, then the EntryPoint',
      calls: [transfer, { to: ENTRY_POINT, value: 0n, data: '0x' }],
    },
  ];

  // AG9 S2: the allow-list and the approval switch (agent-recipients.ts).
  const FRIEND: Address = '0x00000000000000000000000000000000000f1e4d';
  const money = (
    functionName: string,
    args: readonly unknown[],
    to: Address = USDC_SEPOLIA,
  ): Call => {
    const item = RECIPIENT_ABI.find(
      (entry) => entry.name === functionName && entry.inputs.length === args.length,
    );
    if (item === undefined) throw new Error(`no ${functionName}/${String(args.length)}`);
    return { to, value: 0n, data: encodeFunctionData({ abi: [item], args } as never) };
  };
  const recipientCalls: { what: string; calls: Call[] }[] = [
    { what: 'transfer to a friend', calls: [money('transfer', [FRIEND, 1n])] },
    { what: 'transfer to a stranger', calls: [money('transfer', [RECIPIENT, 1n])] },
    { what: 'transferFrom to a stranger', calls: [money('transferFrom', [FRIEND, RECIPIENT, 1n])] },
    { what: '721 safeTransferFrom', calls: [money('safeTransferFrom', [FRIEND, RECIPIENT, 1n])] },
    {
      what: '721 safeTransferFrom with data',
      calls: [money('safeTransferFrom', [FRIEND, RECIPIENT, 1n, '0x01'])],
    },
    {
      what: '1155 safeTransferFrom',
      calls: [money('safeTransferFrom', [FRIEND, RECIPIENT, 1n, 2n, '0x'])],
    },
    {
      what: '1155 batch',
      calls: [money('safeBatchTransferFrom', [FRIEND, RECIPIENT, [1n], [2n], '0x'])],
    },
    { what: 'approve a friend', calls: [money('approve', [FRIEND, 5n])] },
    { what: 'approve a stranger', calls: [money('approve', [RECIPIENT, 5n])] },
    { what: 'approve a stranger 0', calls: [money('approve', [RECIPIENT, 0n])] },
    { what: 'increaseAllowance', calls: [money('increaseAllowance', [RECIPIENT, 1n])] },
    { what: 'setApprovalForAll true', calls: [money('setApprovalForAll', [RECIPIENT, true])] },
    { what: 'setApprovalForAll false', calls: [money('setApprovalForAll', [RECIPIENT, false])] },
    {
      what: 'Permit2 approve',
      calls: [money('approve', [USDC_SEPOLIA, RECIPIENT, 1n, 0], PERMIT2)],
    },
    {
      what: 'Permit2-shaped approve elsewhere',
      calls: [money('approve', [USDC_SEPOLIA, RECIPIENT, 1n, 0], FRIEND)],
    },
    {
      what: 'a known selector, bad data',
      calls: [{ to: USDC_SEPOLIA, value: 0n, data: '0xa9059cbb12' }],
    },
    { what: 'unknown function', calls: [{ to: USDC_SEPOLIA, value: 0n, data: '0x12345678' }] },
    { what: 'ETH to a stranger', calls: [{ to: RECIPIENT, value: 1n, data: '0x' }] },
    { what: 'ETH to a friend', calls: [{ to: FRIEND, value: 1n, data: '0x' }] },
  ];
  const recipientRules: { allowed: Address[]; allowPermit: boolean }[] = [
    { allowed: [], allowPermit: false },
    { allowed: [], allowPermit: true },
    { allowed: [USDC_SEPOLIA, FRIEND, PERMIT2], allowPermit: false },
    { allowed: [USDC_SEPOLIA, FRIEND, PERMIT2], allowPermit: true },
  ];

  return {
    chains: CHAINS.filter((chain) => chain.testnet).map((chain) => ({
      chainId: chain.chain.id,
      name: chain.key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
      nativeSymbol: chain.chain.nativeCurrency.symbol,
      nativeDecimals: chain.chain.nativeCurrency.decimals,
      defaultRpc: chain.chain.rpcUrls.default.http[0],
      stablecoins: chain.stablecoins.map((coin) => ({
        symbol: coin.symbol,
        address: coin.address,
        decimals: coin.decimals,
      })),
    })),
    constants: {
      entryPoint: ENTRY_POINT_ADDRESS,
      kernelFactory: KERNEL_FACTORY,
      factoryStaker: FACTORY_STAKER,
      kernelProxyInitCodeHash: KERNEL_PROXY_INIT_CODE_HASH,
      weightedValidator: WEIGHTED_VALIDATOR_ADDRESS,
      weightedEcdsaValidator: WEIGHTED_ECDSA_VALIDATOR_ADDRESS,
      recoveryAction: RECOVERY_ACTION_ADDRESS,
      maxGuardians: MAX_GUARDIANS,
      guardianThreshold: GUARDIAN_THRESHOLD,
      guardianWeight: GUARDIAN_WEIGHT,
      agentSaltDomain: AGENT_SALT_DOMAIN,
      permit2: PERMIT2,
      zenlandFactories: Object.fromEntries(ZENLAND_FACTORIES),
      zenlandPermitSelectors: zenlandFactoryAbi
        .filter((item) => item.name.endsWith('WithPermit'))
        .map((item) => toFunctionSelector(item)),
    },
    keys: KEYS.map((privateKey) => ({ privateKey, address: privateKeyToAddress(privateKey) })),
    abi: ABI_CASES.map((c) => ({
      types: c.types,
      values: json(c.values),
      encoded: encodeAbiParameters(c.types, c.values),
    })),
    functions: FUNCTION_CASES.map((c) => ({
      abi: c.abi,
      functionName: c.functionName,
      args: json(c.args),
      data: encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args }),
    })),
    typedData: TYPED_CASES.map((typedData) => ({
      typedData: json(typedData),
      hash: hashTypedData(typedData),
    })),
    agentWallet: {
      agentId: AGENT_ID,
      agentKey: AGENT_KEY,
      agentSigner: agent.address,
      ownerKeys: ownerKeys.map(guardianJson),
      validatorData: encodeValidatorData(guardians),
      initializeCall: kernelInitializeCall(guardians),
      salt: wallet.salt,
      factory: wallet.factory,
      factoryData: wallet.factoryData,
      address: wallet.address,
    },
    userOps: json(userOps),
    messages: json(messageVectors),
    registration: {
      purpose: 'agent signer',
      account: AGENT_ID,
      signer: agent.address,
      hash: signerRegistrationHash({
        purpose: 'agent signer',
        account: AGENT_ID,
        signer: agent.address,
      }),
      proof: await agent.signRegistration({ purpose: 'agent signer', account: AGENT_ID }),
    },
    refusals: json(
      refusalCases.map((c) => ({
        what: c.what,
        chainId: SEPOLIA,
        wallet: wallet.address,
        calls: c.calls,
        refused: agentCallRefusal(c.calls, { wallet: wallet.address, chain: sepolia }) !== null,
      })),
    ),
    recipients: json(
      recipientCalls.flatMap((c) =>
        recipientRules.map((rules) => ({
          what: c.what,
          calls: c.calls,
          allowed: rules.allowed,
          allowPermit: rules.allowPermit,
          refused: agentRecipientRefusal(c.calls, rules) !== null,
        })),
      ),
    ),
    typedDataChecks: TYPED_CHECK_CASES.map((typedData) => {
      const decoded = decodeTypedMessage(typedData, sepolia);
      return {
        chainId: SEPOLIA,
        typedData: json(typedData),
        warnings: decoded.kind === 'typed' ? decoded.warnings : [],
      };
    }),
  };
}

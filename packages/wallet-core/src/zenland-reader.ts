// Chain reads behind Zenland calls on the approval screen (spec §2, T1): which call targets are escrows (the factory's
// `isEscrow`, never a selector guess) with each escrow's token, amount, parties and state, and the escrow address an
// `acceptOffer` / `createOrder` will create (`predictEscrow`). Read through the
// page's own client, never from the API or the partner. A read that fails leaves the entry out: the call is then
// shown as an unknown call, or its escrow address as "not read".
import { isAddressEqual, size, slice, toFunctionSelector } from 'viem';
import type { Address, Hex, PublicClient } from 'viem';
import type { Call } from './calls.ts';
import {
  NO_ZENLAND_FACTS,
  ZENLAND_ESCROW_STATES,
  ZENLAND_ROLE_OFFER,
  ZENLAND_ROLE_ORDER,
  predictedKey,
  zenlandEscrowAbi,
  zenlandFactory,
  zenlandFactoryAbi,
} from './zenland.ts';
import type { ZenlandEscrowFacts, ZenlandFacts } from './zenland.ts';
import { decodeZenlandFactoryCall } from './zenland-factory-call.ts';

type Reader = Pick<PublicClient, 'readContract'>;

/** Selectors of the escrow's state-changing functions: only calls with one of them are checked with `isEscrow`. */
const ESCROW_ACTION_SELECTORS: ReadonlySet<Hex> = new Set(
  zenlandEscrowAbi
    .filter((f) => f.stateMutability === 'nonpayable')
    .map((f) => toFunctionSelector(f)),
);

type Prediction = {
  readonly key: string;
  readonly read: () => Promise<Address>;
};

function predictionOf(
  call: Call,
  factory: Address,
  wallet: Address,
  client: Reader,
): Prediction | null {
  const decoded = decodeZenlandFactoryCall(call.data);
  if (decoded === null) return null;
  const predict = (role: Hex, salt: Hex, creator: Address, version: bigint): Prediction => ({
    key: predictedKey(role, salt, creator, version),
    read: () =>
      client.readContract({
        address: factory,
        abi: zenlandFactoryAbi,
        functionName: 'predictEscrow',
        args: [role, salt, creator, version],
      }),
  });
  switch (decoded.name) {
    case 'acceptOffer': {
      const o = decoded.offer;
      return predict(ZENLAND_ROLE_OFFER, o.salt, o.seller, o.version);
    }
    case 'createOrder': {
      const p = decoded.order;
      return predict(ZENLAND_ROLE_ORDER, p.salt, wallet, p.version);
    }
    case 'permit':
    case 'approveOffer':
    case 'revokeOffer':
    case 'publishOffer':
      return null;
  }
}

async function escrowFacts(client: Reader, escrow: Address): Promise<ZenlandEscrowFacts> {
  const read = <F extends 'token' | 'buyer' | 'seller' | 'agent'>(functionName: F) =>
    client.readContract({ address: escrow, abi: zenlandEscrowAbi, functionName });
  const [token, buyer, seller, agent, amount, state] = await Promise.all([
    read('token'),
    read('buyer'),
    read('seller'),
    read('agent'),
    client.readContract({ address: escrow, abi: zenlandEscrowAbi, functionName: 'amount' }),
    client.readContract({ address: escrow, abi: zenlandEscrowAbi, functionName: 'state' }),
  ]);
  return { token, buyer, seller, agent, amount, state: ZENLAND_ESCROW_STATES[state] ?? null };
}

async function settled<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

export async function readZenlandFacts(args: {
  readonly client: Reader;
  readonly chainId: number;
  readonly wallet: Address;
  readonly calls: readonly Call[];
}): Promise<ZenlandFacts> {
  const factory = zenlandFactory(args.chainId);
  if (factory === null) return NO_ZENLAND_FACTS;
  const { client } = args;

  const predictions = args.calls
    .filter((c) => c.value === 0n && isAddressEqual(c.to, factory))
    .map((c) => predictionOf(c, factory, args.wallet, client))
    .filter((p): p is Prediction => p !== null);
  const candidates = [
    ...new Set(
      args.calls
        .filter(
          (c) =>
            c.value === 0n &&
            !isAddressEqual(c.to, factory) &&
            size(c.data) >= 4 &&
            ESCROW_ACTION_SELECTORS.has(slice(c.data, 0, 4)),
        )
        .map((c) => c.to.toLowerCase() as Address),
    ),
  ];

  const [predicted, escrows] = await Promise.all([
    Promise.all(predictions.map(async (p) => [p.key, await settled(p.read())] as const)),
    Promise.all(
      candidates.map(async (escrow) => {
        const isEscrow = await settled(
          client.readContract({
            address: factory,
            abi: zenlandFactoryAbi,
            functionName: 'isEscrow',
            args: [escrow],
          }),
        );
        if (isEscrow !== true) return [escrow, null] as const;
        return [escrow, await settled(escrowFacts(client, escrow))] as const;
      }),
    ),
  ]);
  return {
    predicted: new Map(predicted.filter((e): e is readonly [string, Address] => e[1] !== null)),
    escrows: new Map(
      escrows.filter((e): e is readonly [Address, ZenlandEscrowFacts] => e[1] !== null),
    ),
  };
}

// Test-only PublicClient that plays a load-balanced public RPC (V13 finding 1, V12 part 2): every request for
// `latest` (and `eth_blockNumber`) goes to the next backend in `latest`, round robin, some of them a block or two
// behind; a request for an explicit block number is answered from exactly that block's state. Each block's state is
// a `fakeChain` (fake-chain.ts).
import { createPublicClient, custom, hexToBigInt } from 'viem';
import type { PublicClient } from 'viem';
import { fakeChain } from './fake-chain.ts';
import type { FakeWallet } from './fake-chain.ts';

export type LaggingChain = {
  readonly client: PublicClient;
  /** Every block a request was answered from, in order (`eth_blockNumber` included). */
  readonly answeredFrom: bigint[];
};

/** Where the block tag sits in each method's params. */
const BLOCK_PARAM: Readonly<Record<string, number>> = {
  eth_call: 1,
  eth_getCode: 1,
  eth_getBalance: 1,
  eth_getStorageAt: 2,
};

export function laggingChain(args: {
  /** The state at each block number. */
  readonly blocks: ReadonlyMap<bigint, readonly FakeWallet[]>;
  /** The block each successive `latest` request is answered from (cycled). */
  readonly latest: readonly bigint[];
}): LaggingChain {
  const chains = new Map([...args.blocks].map(([n, wallets]) => [n, fakeChain(wallets)]));
  const answeredFrom: bigint[] = [];
  let next = 0;
  const nextLatest = (): bigint => {
    const n = args.latest[next % args.latest.length];
    next += 1;
    if (n === undefined) throw new Error('lagging chain: no latest blocks');
    return n;
  };
  const client = createPublicClient({
    transport: custom({
      request({ method, params }: { method: string; params?: unknown }) {
        if (method === 'eth_chainId') return Promise.resolve('0x1');
        if (method === 'eth_blockNumber') {
          const n = nextLatest();
          answeredFrom.push(n);
          return Promise.resolve(`0x${n.toString(16)}`);
        }
        const at = BLOCK_PARAM[method];
        const list = Array.isArray(params) ? [...(params as unknown[])] : [];
        if (at === undefined) throw new Error(`lagging chain: ${method} not handled`);
        const tag = list[at] ?? 'latest';
        const block =
          tag === 'latest' ? nextLatest() : hexToBigInt(tag as `0x${string}`, { signed: false });
        const chain = chains.get(block);
        if (chain === undefined) throw new Error(`header not found (block ${block.toString()})`);
        answeredFrom.push(block);
        return chain.request({ method, params: list } as never);
      },
    }),
  });
  return { client, answeredFrom };
}

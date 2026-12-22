// One userOp from the agent's wallet (spec §14.3 "T1 for agents"): the SDK builds the callData itself, refuses what an
// agent may never send (wallet-core `agentCallRefusal`: keys, modules, recovery, the wallet itself, the EntryPoint),
// asks the API only for gas + paymaster fields, computes the userOp hash itself and refuses a quote whose hash differs
// (the API's paymaster signature would then be for another op), signs it with the agent key at the key's index in the
// list read on-chain (E1: wallet-core `EcdsaSigner.signUserOp`), sends it and waits for its receipt.
// AG9 S11b: "included" from the API is only a hint. The op counts as landed once the SDK's own RPC shows the
// EntryPoint's `UserOperationEvent` for exactly this hash in the transaction the API named (wallet-core
// `findUserOpOutcome`), and success is that event's, never the API's. A named transaction without it is a lie: refused.
import {
  agentCallRefusal,
  applyGasQuote,
  buildUserOp,
  findUserOpOutcome,
  readNonce,
  readWalletOnChain,
  sameGuardian,
  userOpHash,
  userOpToJson,
} from '@nyknyc/wallet-core';
import type { Call, ChainConfig, EcdsaSigner, WalletDeployment } from '@nyknyc/wallet-core';
import type { Hex, PublicClient } from 'viem';
import { numberToHex } from 'viem';
import type { AgentApi } from './api.ts';
import { chainName } from './chains.ts';

export type OpResult = {
  readonly chainId: number;
  readonly userOpHash: Hex;
  readonly transactionHash: Hex;
  readonly success: boolean;
  /** Who paid the network fee: the owner's gas balance, or a dapp that pays for agents. */
  readonly payer: 'owner' | 'dapp';
  /** The most the fee could be (micro-USD); the charge is what the op really used, never more. */
  readonly maxFeeMicros: bigint;
};

export type OpDeps = {
  readonly api: AgentApi;
  readonly signer: EcdsaSigner;
  readonly deployment: WalletDeployment;
  readonly client: (chain: ChainConfig) => PublicClient;
  /** How long to wait for the op to land, and how often to ask (ms). */
  readonly wait: { readonly timeoutMs: number; readonly pollMs: number };
  readonly sleep: (ms: number) => Promise<void>;
};

/** Throws with the reason when an agent may not send `calls` (checked again by the API, never only there). */
export function assertAgentMayCall(
  calls: readonly Call[],
  deployment: WalletDeployment,
  chain: ChainConfig,
): void {
  const refusal = agentCallRefusal(calls, { wallet: deployment.address, chain });
  if (refusal !== null) throw new Error(`refused: ${refusal}`);
}

export async function sendCalls(
  deps: OpDeps,
  chain: ChainConfig,
  calls: readonly Call[],
  options: { readonly appId?: string | undefined } = {},
): Promise<OpResult> {
  assertAgentMayCall(calls, deps.deployment, chain);
  const chainId = chain.chain.id;
  const client = deps.client(chain);
  const { wallet, guardians, blockNumber } = await readWalletOnChain(client, deps.deployment);
  if (!guardians.some((guardian) => sameGuardian(guardian, deps.signer.guardian)))
    throw new Error(
      `the owner removed this agent's key from its wallet on ${chainName(chain)}: it can't sign there any more`,
    );
  const built = buildUserOp({
    wallet,
    nonce: await readNonce(client, deps.deployment.address, blockNumber),
    calls,
  });
  const answer = await deps.api.quote({
    chainId,
    ...(options.appId === undefined ? {} : { appId: options.appId }),
    userOp: {
      sender: built.sender,
      nonce: numberToHex(built.nonce),
      callData: built.callData,
      ...(built.factory === undefined || built.factoryData === undefined
        ? {}
        : { factory: built.factory, factoryData: built.factoryData }),
    },
  });
  // Only gas and paymaster fields are copied (T1); the hash is ours.
  const quoted = applyGasQuote(built, answer.quote);
  const hash = userOpHash(quoted, chainId);
  if (hash !== answer.userOpHash)
    throw new Error(
      "the NYKNYC API's quote is for a different op than the one built here: not signing it",
    );
  const signed = await deps.signer.signUserOp({ op: quoted, chainId, guardians });
  const sent = await deps.api.send({ chainId, userOp: userOpToJson(signed) });
  if (sent !== hash) throw new Error('the NYKNYC API answered the send with another op hash');

  const until = Date.now() + deps.wait.timeoutMs;
  for (;;) {
    const status = await deps.api.op(chainId, hash);
    const named = status.status === 'included' ? status.transactionHash : null;
    const landed = named === null ? null : await readLanded(client, named, hash, chain);
    if (named !== null && landed !== null)
      return {
        chainId,
        userOpHash: hash,
        transactionHash: named,
        success: landed.success,
        payer: answer.payer === 'sponsor' ? 'dapp' : 'owner',
        maxFeeMicros: answer.maxMicros,
      };
    if (Date.now() >= until) {
      const seconds = String(Math.round(deps.wait.timeoutMs / 1000));
      throw new Error(
        named === null
          ? `sent, but not on ${chainName(chain)} after ${seconds} s yet (op ${hash}); check activity() before sending again`
          : `sent; the NYKNYC API says it landed in transaction ${named}, but ${chainName(chain)} doesn't show that transaction after ${seconds} s (op ${hash}); check activity() before sending again`,
      );
    }
    await deps.sleep(deps.wait.pollMs);
  }
}

/**
 * The op's outcome read from the chain (AG9 S11b): null while the RPC doesn't have the transaction yet (or can't be
 * read); throws when the transaction is there but doesn't carry this op.
 */
async function readLanded(
  client: PublicClient,
  transactionHash: Hex,
  hash: Hex,
  chain: ChainConfig,
): Promise<{ success: boolean } | null> {
  let logs;
  try {
    ({ logs } = await client.getTransactionReceipt({ hash: transactionHash }));
  } catch {
    // Not there yet (a lagging RPC), or the RPC failed this time: keep waiting until the timeout.
    return null;
  }
  const outcome = findUserOpOutcome(logs, hash);
  if (outcome === null)
    throw new Error(
      `the NYKNYC API says op ${hash} landed in transaction ${transactionHash}, but that transaction on ${chainName(chain)} doesn't carry it: not trusting the answer. Check activity() and the explorer before sending again`,
    );
  return { success: outcome.success };
}

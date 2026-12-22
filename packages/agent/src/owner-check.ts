// "Who checks the owner's half" (spec §14.3): the API puts the owner's keys into the agent wallet, so a lying API could
// slip its own key in and later empty the wallet. The SDK accepts the wallet the API names only after computing it
// itself: entry 0 is this agent's key, the address is `getAddress(initData, salt)` computed here (wallet-core
// `createAgentWallet`, A3/E2), and entries 1… are the keys of the owner wallet the DEVELOPER named
// (NYKNYC_OWNER_WALLET), read here:
//   - the owner wallet's list read on-chain on a network where it is deployed (one block per read), or
//   - where it is deployed on none of the agent networks, its original list: those keys + the salt the API names give
//     exactly NYKNYC_OWNER_WALLET (a CREATE2 address commits to both, so neither can be made up).
// The checked wallet is then pinned (key file, or NYKNYC_AGENT_WALLET): later opens compare the address only, because
// the owner's list may change after registration (a new device) while the agent wallet keeps the list it was made with.
// Unpinned (an env key without NYKNYC_AGENT_WALLET, or a key file that couldn't be written), an on-chain list that
// still holds every key of the agent wallet's owner half counts too (AG9 S5: the owner added a device since): each
// of those keys is one the owner wallet lists now, so the API can't have slipped its own in.
import {
  accountIdToUint,
  createAgentWallet,
  isDeployed,
  readDeployedGuardians,
  sameGuardian,
  walletAddress,
} from '@nyknyc/wallet-core';
import type { ChainConfig, Guardian, WalletDeployment } from '@nyknyc/wallet-core';
import type { Address, PublicClient } from 'viem';
import { isAddressEqual } from 'viem';
import type { WalletView } from './api.ts';
import { chainName } from './chains.ts';

export type OwnerCheck =
  | { readonly kind: 'pinned' }
  | { readonly kind: 'on-chain'; readonly chain: ChainConfig }
  | { readonly kind: 'original' };

const sameList = (a: readonly Guardian[], b: readonly Guardian[]) =>
  a.length === b.length &&
  a.every((guardian, i) => b[i] !== undefined && sameGuardian(guardian, b[i]));

/** Every key of `keys` is in `list` (and there is at least one). */
const holdsAll = (list: readonly Guardian[] | null, keys: readonly Guardian[]) =>
  list !== null &&
  keys.length > 0 &&
  keys.every((key) => list.some((guardian) => sameGuardian(guardian, key)));

/** The agent wallet computed here from the view; throws unless the API's address and deploy data are exactly it. */
export function agentDeployment(view: WalletView, agentSigner: Address): WalletDeployment {
  if (!isAddressEqual(view.signer, agentSigner))
    throw new Error("the NYKNYC API names another key as this agent's signer: refusing the wallet");
  const deployment = createAgentWallet({
    agentId: accountIdToUint(view.agent.id),
    agentSigner,
    ownerGuardians: view.ownerKeys,
  });
  if (
    !isAddressEqual(deployment.address, view.address) ||
    deployment.salt !== view.salt.toLowerCase() ||
    !isAddressEqual(deployment.factory, view.factory) ||
    deployment.factoryData.toLowerCase() !== view.factoryData.toLowerCase()
  )
    throw new Error("the NYKNYC API's agent wallet isn't the one its keys give: refusing it");
  return deployment;
}

/**
 * Throws unless the owner's half of `view` is `ownerWallet`'s (above), or the wallet was pinned before. `chains` are
 * read all at once; a network that can't be read refuses (it could be the one where the owner's list changed).
 */
export async function checkOwnerKeys(args: {
  readonly view: WalletView;
  readonly ownerWallet: Address;
  readonly pinned: Address | null;
  readonly chains: readonly ChainConfig[];
  readonly client: (chain: ChainConfig) => PublicClient;
}): Promise<OwnerCheck> {
  const { view, ownerWallet } = args;
  if (args.pinned !== null) {
    if (!isAddressEqual(args.pinned, view.address))
      throw new Error(
        `the NYKNYC API names agent wallet ${view.address}, but this key was checked with ${args.pinned}: refusing`,
      );
    return { kind: 'pinned' };
  }
  if (!isAddressEqual(view.ownerWallet, ownerWallet))
    throw new Error(
      `this agent belongs to the NYKNYC wallet ${view.ownerWallet}, not NYKNYC_OWNER_WALLET ${ownerWallet}: check the owner wallet you set, or the API key`,
    );
  const reads = await Promise.all(
    args.chains.map(async (chain) => {
      const client = args.client(chain);
      try {
        const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
        if (!(await isDeployed(client, ownerWallet, blockNumber))) return { chain, list: null };
        return { chain, list: await readDeployedGuardians(client, ownerWallet, blockNumber) };
      } catch {
        throw new Error(`couldn't read the owner wallet's keys on ${chainName(chain)}; try again`);
      }
    }),
  );
  const deployed = reads.filter((read) => read.list !== null);
  const match =
    deployed.find((read) => sameList(read.list, view.ownerKeys)) ??
    deployed.find((read) => holdsAll(read.list, view.ownerKeys));
  if (match !== undefined) return { kind: 'on-chain', chain: match.chain };
  if (
    deployed.length === 0 &&
    isAddressEqual(walletAddress(view.ownerKeys, view.ownerSalt), ownerWallet)
  )
    return { kind: 'original' };
  throw new Error(
    "the keys NYKNYC put next to the agent's aren't the owner wallet's keys: refusing this wallet (if the owner changed their keys since this agent registered, pin the wallet you checked with NYKNYC_AGENT_WALLET)",
  );
}

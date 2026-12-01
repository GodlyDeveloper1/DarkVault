// The EVM side of an onchain lot, from the browser: a wallet extension
// (window.ethereum) sends the few transactions a lot needs. Nothing here goes
// to the Dark Vault server. Every call is plain ABI with static arguments
// (vault-core onchain.ts), so no library is needed.
//
//   seller:  approve + lock        (puts the lot in the LotLocker)
//   anyone:  relay                 (puts the site's signed result on VaultOutcomes)
//   winner:  claim                 (sends the lot to the address in the bid)
//
// The Zcash side keeps its own wallet rules (lib/wallet.ts): connecting an EVM
// wallet here is only for these transactions, and the site never learns the
// account that sends them.
import { callData, EVM_CHAINS } from "vault-core";
import type { SignedOutcome } from "./types";

interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

const RPC: Record<number, string> = {
  84532: "https://sepolia.base.org",
  11155111: "https://ethereum-sepolia-rpc.publicnode.com",
  1301: "https://sepolia.unichain.org",
};

function provider(): Eip1193 {
  const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
  if (!eth) throw new Error("No EVM wallet found in this browser. Install one (MetaMask, Rabby, Coinbase Wallet) and reload.");
  return eth;
}

export const hasEvmWallet = () => typeof window !== "undefined" && !!(window as { ethereum?: unknown }).ethereum;

export async function connect(): Promise<string> {
  const accounts = (await provider().request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts?.[0]) throw new Error("The wallet gave no account.");
  return accounts[0].toLowerCase();
}

async function onChain(chainId: number): Promise<void> {
  const eth = provider();
  const hex = "0x" + chainId.toString(16);
  if (((await eth.request({ method: "eth_chainId" })) as string).toLowerCase() === hex) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    // 4902: the wallet doesn't know this chain yet.
    if ((e as { code?: number }).code !== 4902) throw e;
    const c = EVM_CHAINS[chainId];
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: hex, chainName: c?.name ?? `Chain ${chainId}`, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [RPC[chainId]], blockExplorerUrls: c ? [c.explorer] : [] }],
    });
  }
}

/** Sends one transaction on `chainId` and waits until it is in a block. Returns its hash. */
async function send(chainId: number, to: string, data: string, onSent?: (hash: string) => void): Promise<string> {
  const from = await connect();
  await onChain(chainId);
  const eth = provider();
  const hash = (await eth.request({ method: "eth_sendTransaction", params: [{ from, to, data }] })) as string;
  onSent?.(hash);
  for (let i = 0; i < 120; i++) {
    const receipt = (await eth.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
    if (receipt?.status) {
      if (receipt.status !== "0x1") throw new Error("The transaction failed on chain. Nothing was changed.");
      return hash;
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return hash;
}

export async function lockLot(
  lot: { chain_id: number; locker: string; lot_key: string; token: string; token_kind: number; value: string },
  onStep: (step: "approve" | "lock", hash: string) => void,
): Promise<string> {
  // approve(address,uint256) is the same call for an NFT (token id) and for tokens (amount).
  await send(lot.chain_id, lot.token, callData("approve(address,uint256)", lot.locker.toLowerCase(), BigInt(lot.value)), (h) => onStep("approve", h));
  return send(lot.chain_id, lot.locker, callData("lock(bytes32,address,uint8,uint256)", lot.lot_key, lot.token.toLowerCase(), lot.token_kind, BigInt(lot.value)), (h) => onStep("lock", h));
}

export function relayOutcome(outcomes: { chain_id: number; address: string }, lotKey: string, r: SignedOutcome, onSent?: (hash: string) => void): Promise<string> {
  return send(
    outcomes.chain_id,
    outcomes.address,
    callData("relay(bytes32,bytes32,uint8,uint64,uint8,bytes32,bytes32)", lotKey, r.claim_hash, r.kind, r.valid_until, r.v, r.r, r.s),
    onSent,
  );
}

export function claimLot(lot: { chain_id: number; locker: string; lot_key: string }, to: string, salt: string, onSent?: (hash: string) => void): Promise<string> {
  return send(lot.chain_id, lot.locker, callData("claim(bytes32,address,bytes32)", lot.lot_key, to.toLowerCase(), salt), onSent);
}

export const explorerTx = (chainId: number, hash: string) => `${EVM_CHAINS[chainId]?.explorer ?? ""}/tx/${hash}`;
export const explorerAddress = (chainId: number, address: string) => `${EVM_CHAINS[chainId]?.explorer ?? ""}/address/${address}`;
export const reactorLink = (address: string) => `https://lasna.reactscan.net/address/${address}`;

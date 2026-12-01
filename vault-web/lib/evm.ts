// Onchain lots: what the server needs from the EVM side (contracts in reactive/).
//
// The server holds one EVM key, made on first use and kept in the data folder
// next to the receipt key. It signs results and nothing else: it holds no
// coins and sends no transactions. Whoever wants a result on chain (the
// winner, the seller, anyone) relays the signature to VaultOutcomes, and the
// Reactive Network does the rest. The server only reads, from one chain:
// whether a lot is locked, whether a result has been relayed, and whether the
// lot has been claimed.
//
// Configuration (all of it public, none of it secret):
//   VAULT_EVM_OUTCOMES        the VaultOutcomes contract (on VAULT_EVM_OUTCOMES_CHAIN)
//   VAULT_EVM_OUTCOMES_CHAIN  its chain id, 84532 (Base Sepolia) by default
//   VAULT_EVM_LOCKERS         the LotLockers, "chainId:address,chainId:address"
//   VAULT_EVM_REACTOR         the VaultReactor on Reactive Lasna (shown, not used)
//   VAULT_EVM_RPC_<chainId>   an RPC to use in place of the public default
// Without VAULT_EVM_OUTCOMES and at least one locker, onchain lots are off.
import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { callData, EVM_CHAINS, evmAddressOf, isEvmAddress, newEvmSecret, outcomeDigest, signDigest, words, type EvmSignature } from "vault-core";
import { DATA_DIR } from "./datadir";
import type { SignedOutcome } from "./types";

const DEFAULT_RPC: Record<number, string> = {
  84532: "https://sepolia.base.org",
  11155111: "https://ethereum-sepolia-rpc.publicnode.com",
  1301: "https://sepolia.unichain.org",
  5318007: "https://lasna-rpc.rnk.dev/",
};

export interface OnchainConfig {
  outcomes: { chain_id: number; address: string };
  lockers: { chain_id: number; address: string; name: string; explorer: string }[];
  reactor: string | null;
}

export function onchainConfig(): OnchainConfig | null {
  const outcomes = process.env.VAULT_EVM_OUTCOMES?.trim() ?? "";
  const chainId = Number(process.env.VAULT_EVM_OUTCOMES_CHAIN ?? 84532);
  if (!isEvmAddress(outcomes) || !EVM_CHAINS[chainId]) return null;
  const lockers = (process.env.VAULT_EVM_LOCKERS ?? "")
    .split(",")
    .map((s) => s.trim().split(":"))
    .filter(([c, a]) => EVM_CHAINS[Number(c)] && isEvmAddress(a))
    .map(([c, a]) => ({ chain_id: Number(c), address: a!.toLowerCase(), ...EVM_CHAINS[Number(c)]! }));
  if (!lockers.length) return null;
  const reactor = process.env.VAULT_EVM_REACTOR?.trim();
  return { outcomes: { chain_id: chainId, address: outcomes.toLowerCase() }, lockers, reactor: isEvmAddress(reactor) ? reactor.toLowerCase() : null };
}

export function lockerOn(chainId: number): string | null {
  return onchainConfig()?.lockers.find((l) => l.chain_id === chainId)?.address ?? null;
}

const rpcFor = (chainId: number) => process.env[`VAULT_EVM_RPC_${chainId}`] ?? DEFAULT_RPC[chainId] ?? "";

// ---------------------------------------------------------------------------
// The signing key
// ---------------------------------------------------------------------------

const KEY_FILE = path.join(DATA_DIR, "evm-key.json");
let loading: Promise<{ secret: string; address: string }> | null = null;

async function loadKey(): Promise<{ secret: string; address: string }> {
  const read = async () => {
    const { secret } = JSON.parse(await fs.readFile(KEY_FILE, "utf8")) as { secret: string };
    return { secret, address: evmAddressOf(secret) };
  };
  try {
    return await read();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    // "wx": never replaces a key that is already there. VaultOutcomes trusts this one address for good.
    await fs.writeFile(KEY_FILE, JSON.stringify({ secret: newEvmSecret(), made_at: new Date().toISOString() }, null, 1), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return read();
}

function reporterKey() {
  loading ??= loadKey().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** The address VaultOutcomes must be deployed with as its reporter. */
export async function reporterAddress(): Promise<string | null> {
  try {
    return (await reporterKey()).address;
  } catch {
    return null;
  }
}

/** A result for one lot, signed for VaultOutcomes. */
export async function signOutcome(lotKey: string, claimHash: string, kind: 1 | 2, validUntil: number): Promise<SignedOutcome> {
  const cfg = onchainConfig();
  if (!cfg) throw new Error("onchain lots are not configured");
  const digest = outcomeDigest({ chainId: cfg.outcomes.chain_id, outcomes: cfg.outcomes.address, lotKey, claimHash, kind, validUntil });
  const sig: EvmSignature = signDigest((await reporterKey()).secret, digest);
  return { claim_hash: claimHash, kind, valid_until: validUntil, ...sig };
}

// ---------------------------------------------------------------------------
// Reading VaultOutcomes
// ---------------------------------------------------------------------------

async function ethCall(chainId: number, to: string, data: string): Promise<string> {
  const url = rpcFor(chainId);
  if (!url) throw new Error(`no RPC for chain ${chainId}`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
    signal: AbortSignal.timeout(8000),
    cache: "no-store",
  });
  const json = (await res.json()) as { result?: string; error?: { message?: string } };
  if (typeof json.result !== "string") throw new Error(`RPC: ${json.error?.message ?? res.status}`);
  return json.result;
}

export interface LotOnChain {
  lockedOn: number;
  assetHash: string;
  claimHash: string;
  kind: number;
  relayedAt: number;
  claimedAt: number;
}

/** VaultOutcomes.lots(lotKey): what the chain says about one lot. */
export async function readLot(lotKey: string): Promise<LotOnChain> {
  const cfg = onchainConfig();
  if (!cfg) throw new Error("onchain lots are not configured");
  const w = words(await ethCall(cfg.outcomes.chain_id, cfg.outcomes.address, callData("lots(bytes32)", lotKey)));
  if (w.length < 6) throw new Error("VaultOutcomes gave an unexpected answer");
  return {
    lockedOn: Number(BigInt(w[0]!)),
    assetHash: w[1]!,
    claimHash: w[2]!,
    kind: Number(BigInt(w[3]!)),
    relayedAt: Number(BigInt(w[4]!)),
    claimedAt: Number(BigInt(w[5]!)),
  };
}

/** Public, for the pages: where the contracts are and who signs results. */
export async function publicOnchain() {
  const cfg = onchainConfig();
  if (!cfg) return null;
  return { ...cfg, reporter: await reporterAddress(), chains: EVM_CHAINS };
}

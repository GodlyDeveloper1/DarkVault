// Onchain lots: an NFT or tokens on an EVM chain, sold in a Dark Vault auction
// or deal and handed over by the Reactive Network (the contracts are in
// reactive/). What the browser and the server share:
//
//   - the lot key: 32 random bytes made in the seller's browser at listing,
//     the name the lot is locked under in a LotLocker;
//   - the claim hash: keccak256(abi.encode(lotKey, to, salt)), made in the
//     bidder's browser when they bid. `to` (where the lot goes) and `salt`
//     stay in the bidder's ticket. The site only ever sees the hash, and the
//     chain sees it only for the winner;
//   - the asset hash: keccak256(abi.encode(token, kind, value)), what the
//     listing promised, checked against what was locked;
//   - the result: the digest the site signs with its EVM key, which anyone
//     can then relay to VaultOutcomes.
//
// Hex here is 0x-prefixed and lower case, as the EVM tools write it.
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

export const TOKEN_ERC721 = 1;
export const TOKEN_ERC20 = 2;
export const TO_WINNER = 1;
export const TO_SELLER = 2;

/** The chains a LotLocker may stand on. The VaultOutcomes contract is on Base Sepolia. */
export const EVM_CHAINS: Record<number, { name: string; explorer: string }> = {
  84532: { name: "Base Sepolia", explorer: "https://sepolia.basescan.org" },
  11155111: { name: "Ethereum Sepolia", explorer: "https://sepolia.etherscan.io" },
  1301: { name: "Unichain Sepolia", explorer: "https://sepolia.uniscan.xyz" },
};

const HEX32 = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const isBytes32 = (v: unknown): v is string => typeof v === "string" && HEX32.test(v);
export const isEvmAddress = (v: unknown): v is string => typeof v === "string" && ADDRESS.test(v) && !/^0x0{40}$/.test(v);

function bytes(hex: string): Uint8Array {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 || /[^0-9a-fA-F]/.test(h)) throw new Error("not hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function hex(b: Uint8Array): string {
  return "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** One ABI word: a 32-byte value, an address or a number, left padded. */
function word(v: string | number | bigint): Uint8Array {
  const out = new Uint8Array(32);
  if (typeof v === "string") {
    const b = bytes(v);
    if (b.length > 32) throw new Error("too long for one word");
    out.set(b, 32 - b.length);
    return out;
  }
  let n = BigInt(v);
  if (n < 0n || n >= 1n << 256n) throw new Error("out of range");
  for (let i = 31; i >= 0; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
}

/** abi.encode of static values, hashed with keccak256. */
function keccakWords(...values: (string | number | bigint)[]): string {
  const buf = new Uint8Array(values.length * 32);
  values.forEach((v, i) => buf.set(word(v), i * 32));
  return hex(keccak_256(buf));
}

export function keccakText(text: string): string {
  return hex(keccak_256(new TextEncoder().encode(text)));
}

/** 32 random bytes: a lot key, or a claim's salt. */
export function randomBytes32(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

export function claimHashOf(lotKey: string, to: string, salt: string): string {
  if (!isBytes32(lotKey) || !isEvmAddress(to) || !isBytes32(salt)) throw new Error("invalid claim");
  return keccakWords(lotKey, to.toLowerCase(), salt);
}

export function assetHashOf(token: string, tokenKind: number, value: bigint | string): string {
  if (!isEvmAddress(token) || (tokenKind !== TOKEN_ERC721 && tokenKind !== TOKEN_ERC20)) throw new Error("invalid asset");
  return keccakWords(token.toLowerCase(), tokenKind, BigInt(value));
}

export const OUTCOME_TAG = keccakText("DarkVault.outcome.v1");

export interface OutcomeTerms {
  chainId: number;
  /** The VaultOutcomes contract. */
  outcomes: string;
  lotKey: string;
  claimHash: string;
  kind: typeof TO_WINNER | typeof TO_SELLER;
  /** Seconds since 1970: the relay must be mined by then. */
  validUntil: number;
}

/** What VaultOutcomes.digest() returns for the same terms. */
export function outcomeDigest(t: OutcomeTerms): string {
  return keccakWords(OUTCOME_TAG, t.chainId, t.outcomes.toLowerCase(), t.lotKey, t.claimHash, t.kind, t.validUntil);
}

export interface EvmSignature {
  v: number;
  r: string;
  s: string;
}

/** Signs a digest as ecrecover expects it: low s, v of 27 or 28. */
export function signDigest(secret: string, digest: string): EvmSignature {
  const sig = secp256k1.sign(bytes(digest), bytes(secret), { lowS: true });
  return { v: 27 + sig.recovery, r: hex(word(sig.r)), s: hex(word(sig.s)) };
}

/** The EVM address of a secp256k1 secret. */
export function evmAddressOf(secret: string): string {
  const pub = secp256k1.getPublicKey(bytes(secret), false).slice(1);
  return hex(keccak_256(pub).slice(12));
}

export function newEvmSecret(): string {
  return hex(secp256k1.utils.randomPrivateKey());
}

/** ABI-encoded call data for a function of static arguments. */
export function callData(signature: string, ...args: (string | number | bigint)[]): string {
  const sel = bytes(keccakText(signature)).slice(0, 4);
  const buf = new Uint8Array(4 + args.length * 32);
  buf.set(sel, 0);
  args.forEach((a, i) => buf.set(word(a), 4 + i * 32));
  return hex(buf);
}

/** Splits an eth_call result into its 32-byte words. */
export function words(result: string): string[] {
  const h = result.startsWith("0x") ? result.slice(2) : result;
  const out: string[] = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push("0x" + h.slice(i, i + 64).toLowerCase());
  return out;
}

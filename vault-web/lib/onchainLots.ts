// Onchain lots in the auction state machine (lib/engine.ts calls these).
//
// What the chain decides, and what it means here:
//
//   locked on VaultOutcomes, the asset the listing promised ──▶ bidding can open
//   the winner's result relayed                         ──▶ the handover (the
//                                                           winner can claim)
//   claimed, after the winner's result                  ──▶ confirmed: the
//                                                           seller is paid
//   nobody relayed the winner's result in time          ──▶ "not delivered":
//                                                           the winner is refunded,
//                                                           the lot goes back
//
// The site signs a result once and keeps it on the record; the winner's
// result runs out a little before the seller's time to hand over does, so a
// refund can never meet a late relay. A lot can take one result, ever.
import "server-only";
import { TO_SELLER, TO_WINNER } from "vault-core";
import { onchainConfig, readLot, signOutcome } from "./evm";
import type { Auction } from "./types";

/** The winner's result stops being relayable this long before the seller's time to hand over ends. */
const MARGIN_SEC = 15 * 60;
/** How long the result that sends a lot back to the seller can be relayed. */
const BACK_SEC = 14 * 24 * 3600;
/** Read the chain at most this often for one lot. */
const READ_EVERY_MS = 10_000;
/** Stop watching a lot this long after it was last decided. */
const WATCH_MS = 30 * 24 * 3600_000;

const lastRead = new Map<string, number>();

async function read(auction: Auction, now: number) {
  const o = auction.delivery!.onchain!;
  if (now - (lastRead.get(auction.id) ?? 0) < READ_EVERY_MS) return null;
  lastRead.set(auction.id, now);
  if (lastRead.size > 5000) lastRead.clear();
  return readLot(o.lot_key);
}

/** Funding: true once VaultOutcomes says the LotLocker holds what the listing promised. */
export async function lockReady(auction: Auction, now: number): Promise<boolean> {
  const o = auction.delivery?.onchain;
  if (!o) return true;
  if (o.locked_at) return true;
  const lot = await read(auction, now);
  if (!lot || lot.lockedOn === 0) return false;
  if (lot.lockedOn !== o.chain_id || lot.assetHash !== o.asset_hash) {
    o.lock_mismatch = true;
    return false;
  }
  delete o.lock_mismatch;
  o.locked_at = now;
  return true;
}

/**
 * Delivering, and after: signs the results that are due, and moves the
 * handover on from what VaultOutcomes says.
 */
export async function onchainPass(auction: Auction, now: number): Promise<void> {
  const d = auction.delivery;
  const o = d?.onchain;
  if (!d || !o || !onchainConfig()) return;
  const sold = auction.outcome?.sold === true;
  const decidedAt = d.resolution?.at ?? auction.outcome?.decided_at ?? auction.created_at;
  if (o.claimed_at || now - decidedAt > WATCH_MS) return;

  // The winner's result, as soon as the handover clock runs.
  if (sold && d.started_at && d.deliver_by && !o.release && !d.resolution) {
    const winner = auction.bids.find((b) => b.id === auction.outcome!.winner_bid_id);
    if (!winner?.claim_hash) throw new Error("the winning bid has no claim hash");
    const until = Math.floor(d.deliver_by / 1000) - MARGIN_SEC;
    if (until * 1000 > now) o.release = await signOutcome(o.lot_key, winner.claim_hash, TO_WINNER, until);
  }

  // Back to the seller: nothing sold (or the listing never opened), or the
  // winner was refunded. Never once the winner's result is on chain.
  const backDue = o.locked_at && !o.back && o.relayed?.kind !== TO_WINNER && (!sold || d.resolution?.decision === "refund");
  if (backDue) {
    const until = Math.floor(now / 1000) + BACK_SEC;
    o.back = await signOutcome(o.lot_key, "0x" + "00".repeat(32), TO_SELLER, until);
  }

  if (!o.locked_at || !(o.release || o.back)) return;
  const lot = await read(auction, now);
  if (!lot) return;
  if (lot.relayedAt && !o.relayed) o.relayed = { at: lot.relayedAt * 1000, kind: lot.kind === TO_WINNER ? TO_WINNER : TO_SELLER };
  // Read after the winner's result ran out (with room for a block or two),
  // and nothing was relayed: now nothing ever can be, and a refund is safe.
  if (o.release && !lot.relayedAt && now / 1000 > o.release.valid_until + 120) o.expired_unrelayed = true;

  if (o.relayed?.kind === TO_WINNER && o.release && lot.claimHash === o.release.claim_hash) {
    // The result is on chain: that is the handover. The winner can claim from now.
    if (!d.handover && !d.resolution) {
      d.handover = { at: o.relayed.at };
      d.dispute_by = now + d.dispute_seconds * 1000;
    }
    if (lot.claimedAt) {
      o.claimed_at = lot.claimedAt * 1000;
      if (!d.resolution) {
        d.confirmed_at = now;
        d.resolution = { decision: "release", reason: "confirmed", fault: "none", at: now };
      }
    }
  } else if (lot.claimedAt) {
    o.claimed_at = lot.claimedAt * 1000;
  }
}

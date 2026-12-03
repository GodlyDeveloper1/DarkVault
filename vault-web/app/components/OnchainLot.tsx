"use client";

// An onchain lot: an NFT or tokens held in a LotLocker, sold here and handed
// over by the Reactive Network. One panel for the seller, the winner and
// everyone else, each seeing the step that is theirs to take.
//
//   Locked ──▶ Result on chain ──▶ Claimed
//
// Each arrow is the VaultReactor on the Reactive Network reacting to an event
// on one chain and calling a contract on another. No server, no keeper.
import { useState, type ReactNode } from "react";
import { EVM_CHAINS } from "vault-core";
import { claimLot, explorerAddress, explorerTx, hasEvmWallet, lockLot, reactorLink, relayOutcome } from "@/lib/evmWallet";
import type { SignedOutcome } from "@/lib/types";
import type { PublicAuction } from "@/lib/views";
import LocalTime from "@/app/components/LocalTime";

export type OnchainView = NonNullable<NonNullable<PublicAuction["delivery"]>["onchain"]> & {
  release?: SignedOutcome | null;
  back?: SignedOutcome | null;
};

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function assetLine(lot: Pick<OnchainView, "token_kind" | "value" | "token" | "chain_id">): string {
  const chain = EVM_CHAINS[lot.chain_id]?.name ?? `chain ${lot.chain_id}`;
  return lot.token_kind === 1 ? `NFT #${lot.value} of ${short(lot.token)}, on ${chain}` : `${lot.value} units of the token ${short(lot.token)}, on ${chain}`;
}

export default function OnchainLot({
  lot,
  role,
  funding,
  claim,
  refresh,
}: {
  lot: OnchainView;
  role: "seller" | "winner" | "public";
  /** The listing is waiting for its lock (and the seller's bond). */
  funding?: boolean;
  /** The winner's ticket: where the lot goes, and the salt that proves it. */
  claim?: { to: string; salt: string };
  refresh: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tx, setTx] = useState<{ label: string; chain: number; hash: string } | null>(null);
  const home = lot.outcomes;
  const homeName = home ? (EVM_CHAINS[home.chain_id]?.name ?? "the result chain") : "the result chain";
  const toWinner = lot.relayed?.kind === 1;
  const step = lot.claimed_at ? 3 : lot.relayed ? 2 : lot.locked ? 1 : 0;

  async function run(label: string, f: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await f();
      refresh();
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError((e as { code?: number }).code === 4001 ? "You turned it down in your wallet. Nothing was sent." : m);
    } finally {
      setBusy(null);
    }
  }

  const relay = (r: SignedOutcome, label: string) =>
    run(label, () => relayOutcome(home!, lot.lot_key, r, (hash) => setTx({ label, chain: home!.chain_id, hash })));

  const result = role !== "public" ? (lot.release ?? null) : null;
  const back = role === "seller" ? (lot.back ?? null) : null;
  const expired = (r: SignedOutcome) => r.valid_until * 1000 < Date.now();

  return (
    <div className="card onchain" id="onchain-lot">
      <p className="kicker" style={{ marginBottom: 4 }}>
        Onchain lot · handed over by the Reactive Network
      </p>
      <h3 style={{ marginBottom: 6 }}>{assetLine(lot)}</h3>
      <p className="small muted" style={{ marginTop: 0 }}>
        Held by the{" "}
        {lot.locker ? (
          <a href={explorerAddress(lot.chain_id, lot.locker)} target="_blank" rel="noreferrer">
            LotLocker
          </a>
        ) : (
          "LotLocker"
        )}{" "}
        until the result says where it goes. Only the winner&apos;s sealed address can receive it, and nobody, this site included, sees that
        address before the claim.
      </p>

      <ol className="onchain-path" aria-label="Where the lot is">
        {([
          ["Locked", lot.locked ? EVM_CHAINS[lot.chain_id]?.name : "waiting for the seller"],
          ["Result on chain", lot.relayed ? (toWinner ? "to the winner" : "back to the seller") : homeName],
          ["Claimed", lot.claimed_at ? <LocalTime ms={lot.claimed_at} /> : toWinner ? "the winner's to take" : "—"],
        ] as [string, ReactNode][]).map(([name, note], i) => (
          <li key={name} className={step > i ? "done" : step === i ? "on" : undefined}>
            <span className="dot" aria-hidden="true" />
            <strong>{name}</strong>
            <span className="small muted">{note}</span>
          </li>
        ))}
      </ol>
      {lot.reactor && (
        <p className="hint" style={{ marginTop: 0 }}>
          Every arrow is one reaction of the{" "}
          <a href={reactorLink(lot.reactor)} target="_blank" rel="noreferrer">
            VaultReactor
          </a>{" "}
          on Reactive Lasna: it hears an event on one chain and calls a contract on another.
        </p>
      )}

      {lot.lock_mismatch && <p className="error">Something other than this listing&apos;s asset was locked under its key, so bidding can&apos;t open.</p>}

      {/* The seller: lock it, then put a result on chain. */}
      {role === "seller" && !lot.locked && funding && (
        <div className="onchain-act">
          <p className="small">
            <strong>Lock your {lot.token_kind === 1 ? "NFT" : "tokens"}.</strong> Two signatures in your wallet: allow the LotLocker to take it, then
            lock it. Bidding opens once the Reactive Network has reported the lock (and your bond has arrived). If no result comes within 30 days, you
            can take it back.
          </p>
          <button className="primary" id="onchain-lock" disabled={!!busy || !lot.locker} onClick={() => run("lock", () => lockLot({ ...lot, locker: lot.locker! }, (s, hash) => setTx({ label: s === "approve" ? "Allowing the locker" : "Locking", chain: lot.chain_id, hash })))}>
            {busy === "lock" ? "Waiting for your wallet…" : "Lock It With My Wallet"}
          </button>
        </div>
      )}
      {role === "seller" && lot.locked && !lot.relayed && result && !expired(result) && (
        <div className="onchain-act">
          <p className="small">
            <strong>Hand it over.</strong> Put the winner&apos;s result on {homeName}. You are paid once it is there and the winner claims, or the
            time to claim runs out. Anyone can send this, the winner too, but if nobody does by <LocalTime ms={result.valid_until * 1000} /> the
            winner is refunded with your bond.
          </p>
          <button className="primary" id="onchain-relay" disabled={!!busy} onClick={() => relay(result, "Sending the result")}>
            {busy ? "Waiting for your wallet…" : "Send The Result"}
          </button>
        </div>
      )}
      {role === "seller" && lot.locked && !lot.relayed && back && !expired(back) && (
        <div className="onchain-act">
          <p className="small">
            <strong>Take it back.</strong> The lot is not going to a winner. Send this result and the Reactive Network returns it to the account that
            locked it.
          </p>
          <button className="primary" id="onchain-back" disabled={!!busy} onClick={() => relay(back, "Sending it back")}>
            {busy ? "Waiting for your wallet…" : "Return My Lot"}
          </button>
        </div>
      )}

      {/* The winner: send the result if the seller hasn't, then claim. */}
      {role === "winner" && !lot.relayed && result && !expired(result) && (
        <div className="onchain-act">
          <p className="small">
            <strong>You won.</strong> The seller usually sends the result; you can send it yourself, from any account. It names only a hash.
          </p>
          <button id="onchain-relay" disabled={!!busy} onClick={() => relay(result, "Sending the result")}>
            {busy ? "Waiting for your wallet…" : "Send The Result Myself"}
          </button>
        </div>
      )}
      {role === "winner" && toWinner && !lot.claimed_at && (
        <div className="onchain-act">
          {claim ? (
            <>
              <p className="small">
                <strong>Claim it.</strong> It goes to <span className="mono">{short(claim.to)}</span>, the address sealed in your bid, whichever
                account sends this.
              </p>
              <button className="primary" id="onchain-claim" disabled={!!busy || !lot.locker} onClick={() => run("claim", () => claimLot({ ...lot, locker: lot.locker! }, claim.to, claim.salt, (hash) => setTx({ label: "Claiming", chain: lot.chain_id, hash })))}>
                {busy === "claim" ? "Waiting for your wallet…" : "Claim My Lot"}
              </button>
            </>
          ) : (
            <p className="small error">This browser&apos;s ticket has no claim for this lot. Restore the ticket file from the browser you bid in.</p>
          )}
        </div>
      )}
      {role === "winner" && lot.claimed_at && <p className="small">It is yours: the lot left the locker for {claim ? short(claim.to) : "your address"}.</p>}

      {busy && !hasEvmWallet() && <p className="hint">No wallet extension found in this browser.</p>}
      {tx && (
        <p className="hint mono" id="onchain-tx">
          {tx.label}:{" "}
          <a href={explorerTx(tx.chain, tx.hash)} target="_blank" rel="noreferrer">
            {short(tx.hash)}
          </a>
          . The Reactive Network takes it from here; this page catches up in under a minute.
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

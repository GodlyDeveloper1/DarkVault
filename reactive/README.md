# Dark Vault × Reactive: onchain lots

Sell an NFT or tokens on any EVM chain in a Dark Vault sealed-bid auction, paid in shielded ZEC,
and have the lot handed over by the Reactive Network. Nobody watching any chain learns who bid, how much,
who won or what was paid. The winner's address appears once, when they claim. That is the only time it
appears anywhere.

Built for the [Reactive Omni Buildathon](https://dorahacks.io/hackathon/reactive-omni-buildathon).

**Live on testnets:** the deployed addresses and every transaction of a complete sale are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

## Why it needs Reactive

Dark Vault settles on Zcash, where everything is shielded. The thing being sold lives on an EVM chain. Something has to carry
"this lot was sold, to this sealed address" from one world to the other, and "the winner has it" back again, so the seller can
be paid. It has to do that without a server holding the lot or a keeper bot that someone must keep running.

That job goes to the **VaultReactor**, a reactive contract on Reactive Lasna. It listens to events on Base Sepolia and Ethereum
Sepolia, keeps every lot's state for as long as the sale takes, and calls contracts on the other chains when something happens.

```
           Ethereum Sepolia / Base Sepolia                Reactive Lasna                 Base Sepolia
           ───────────────────────────────                ──────────────                 ────────────
 seller ─▶ LotLocker.lock ── LotLocked ───────────────▶ VaultReactor.react ──callback──▶ VaultOutcomes.confirmLocked
                                                         (lot: Locked)                    → Dark Vault opens bidding

                         sealed bids, shielded deposits, time lock, proof of the result: all on Zcash

 anyone ─▶ VaultOutcomes.relay(signed result) ───────────────────────────── OutcomeRelayed ─┐
           LotLocker.settle ◀──callback── VaultReactor.react (lot: Decided) ◀──────────────┘
           → claim opens for the winner's hash, or the lot goes straight back to the seller

 winner ─▶ LotLocker.claim(to, salt) ── LotClaimed ───▶ VaultReactor.react ──callback──▶ VaultOutcomes.confirmClaimed
                                                         (lot: Claimed)                   → Dark Vault pays the seller
```

Three reactions per sale, across three chains, with state kept in between:

| Reactive feature | Where |
|---|---|
| **Persistent state** | `VaultReactor.lots`: each lot's stage (`Locked → Decided → Claimed`), the chain and locker that hold it, what was locked and where the result sent it. It refuses anything out of order: a result for a lot it never saw locked, a second lock under the same key, a claim with no result before it, a seller taking a lot back. |
| **Keeperless automation** | No bot and no cron on our side. The seller's lock opens bidding. A relayed result opens the claim. A claim pays the seller. Each of these is a log that the VaultReactor reacts to. |
| **Cross-chain reactivity** | Lots can sit on Base Sepolia or Ethereum Sepolia; results live on Base Sepolia. One reactive contract joins them. Adding a chain means adding a LotLocker there and listing it in the constructor. |

## What stays private

| Who | Sees |
|---|---|
| Any chain watcher | That a lot was locked, and later a result: a 32-byte hash. Then a claim to some address. No bids, no amounts, no bidders, no price. Payment happens on Zcash, shielded. |
| The Dark Vault site | Each bid's claim **hash**, never the address behind it. The site signs the winner's hash; it can't redirect the lot, because only the address inside the hash can receive it. |
| The relayer | Nothing worth knowing. Anyone can relay a result: the signature is bound to VaultOutcomes on its chain, to the lot, to the claim hash and to a deadline. |

The claim hash is `keccak256(abi.encode(lotKey, to, salt))`. It is made in the bidder's browser when they bid. `to` and `salt`
stay in their ticket. When they claim, `claim(lotKey, to, salt)` can be sent from **any** account, even a stranger's, and the
lot can only go to `to`. So the winner doesn't even need gas on the receiving address.

## The rules the contracts enforce

- **One result per lot, ever.** VaultOutcomes takes the first valid signed result, and only before it runs out.
- **The winner's result runs out before the seller's deadline.** Dark Vault refunds a winner only after it has read the chain
  *after* that moment and seen no relay. So a refund can never meet a late relay, and nobody gets both the lot and the money.
- **The lot must be what the listing promised.** The LotLocker reports a hash of the token, its kind and the id or amount. Dark
  Vault opens bidding only if that matches the listing.
- **Nothing is trapped.** If no result arrives within 30 days of locking, the seller can take the lot back. If the winner never
  claims, it stays theirs to claim. The seller is paid once the result is on chain and their claim window has passed.
- **Only the VaultReactor's callbacks count.** They must arrive through the chain's callback proxy, and the proxy must have
  written the VaultReactor's address into the first argument. The reactor's address is set once, by the deployer, after the
  reactor exists, and can't be changed.
- **No disputes.** An onchain lot is exactly what was locked, so there is nothing to argue about. The by-hand handover, proof
  requests and operator decisions don't apply to it.

## Contracts

| Contract | Chain | What it does |
|---|---|---|
| `LotLocker.sol` | Base Sepolia, Ethereum Sepolia | Holds a lot under its key. `settle` (callback) opens the claim or returns the lot; `claim` releases it to the sealed address; `reclaim` after 30 days with no result. |
| `VaultOutcomes.sol` | Base Sepolia | `relay` checks the site's signature and records the result; `confirmLocked` and `confirmClaimed` (callbacks) record what happened on the lot's chain, for the Dark Vault server to read. |
| `VaultReactor.sol` | Reactive Lasna | Subscribes to `LotLocked`, `LotClaimed` on every locker and `OutcomeRelayed` on VaultOutcomes; keeps each lot's state; asks for the callbacks. Uses `requestCallbackV_1_0` (Omni). |
| `ReactiveCallback.sol` | | Base for the callback receivers: Reactive's `AbstractPayer`, plus a reactor address set once after deployment. |
| `DemoNFT.sol` | Base Sepolia | A tiny ERC-721 anyone can mint, for trying it. |

Reactive's library is a git submodule pinned at a known commit (`lib/reactive-lib-omni`).

## Run the tests

```
git submodule update --init
cd reactive
npm install
npm test
```

Nine tests run the whole loop on one Hardhat chain standing in for three. A mock system contract records subscriptions and
callback requests. The test hands each log to `react()` as the system contract would, and delivers each callback through the
"proxy" the way the real one does. Covered: an NFT sold across chains, tokens sent back unsold, forged and expired
signatures, callbacks from the wrong sender, out-of-order events, the 30-day way out, and pausing.

(If your machine can't download the Solidity compiler, `HARDHAT_SOLCJS=1 npm test` uses the one from npm.)

## Deploy (browser wallet, no private key)

1. Start Dark Vault and open `http://127.0.0.1:3100/api/onchain`. Copy `reporter`: it is the address the server signs results
   with. The server makes its key itself, in its data folder.
2. In `reactive/`: `npm run deploy-page`, then open http://localhost:4100 in a browser that has your wallet extension.
3. Go through the steps. Each one is a transaction you sign:
   - deploy the two LotLockers and VaultOutcomes;
   - optionally turn 0.05 Base Sepolia ETH into 5 lREACT through Reactive's faucet;
   - deploy the VaultReactor on Lasna;
   - call `setReactor` on the three contracts;
   - optionally deploy and mint a demo NFT.
4. Copy the `VAULT_EVM_*` lines the page shows into `vault-web/.env.local` (or the root `.env` for Docker), and restart Dark
   Vault. **Onchain** now appears as a kind of lot on the sell page.

## A sale, end to end (for the demo)

1. **Sell → Onchain**: pick Base Sepolia, an NFT, the DemoNFT address and token id 1. List it, open the seller link, and press
   **Lock It With My Wallet** (approve, then lock). Within a minute the page shows **Locked**: the VaultReactor has told
   VaultOutcomes. Fund the seller's bond as usual and bidding opens.
2. **Bid** from another browser. The bid form asks where the lot should go. Paste a fresh address, or take it from your wallet.
   Only its hash leaves the browser.
3. When bidding ends, Dark Vault opens the time-locked bids, proves the result and moves the price into escrow. All of it is
   shielded, on Zcash.
4. The seller presses **Send The Result** (or the winner does). That is the relay to VaultOutcomes. The VaultReactor opens the
   claim on the LotLocker.
5. The winner presses **Claim My Lot**. The NFT goes to the sealed address. The VaultReactor tells VaultOutcomes, and Dark Vault
   releases the price to the seller.

### What to submit

The buildathon asks for the contracts, the deploy steps, the deployed addresses and a transaction hash for every step of the
workflow. The deploy page prints the addresses and deploy transactions. For one full sale, note:

| Step | Chain | Transaction |
|---|---|---|
| Lock (origin) | Base Sepolia or Ethereum Sepolia | `LotLocker.lock` |
| React to the lock (reactive) | Reactive Lasna | VaultReactor reaction, see lasna.reactscan.net |
| Lock confirmed (destination) | Base Sepolia | `VaultOutcomes.confirmLocked` callback |
| Result relayed (origin) | Base Sepolia | `VaultOutcomes.relay` |
| React to the result (reactive) | Reactive Lasna | VaultReactor reaction |
| Claim opened (destination) | lot's chain | `LotLocker.settle` callback |
| Claim (origin) | lot's chain | `LotLocker.claim` |
| React to the claim (reactive) | Reactive Lasna | VaultReactor reaction |
| Delivery confirmed (destination) | Base Sepolia | `VaultOutcomes.confirmClaimed` callback |

The Reactive MCP server (https://blog.reactive.network/reactive-mcp-live-diagnosis-for-reactive-contracts/) is the quickest
way to see why a reaction or callback didn't happen.

## What this does not do, said plainly

- The seller's EVM account is public: it is the account that locked the lot. That was public anyway, since the lot was theirs.
- The winner's address is public once they claim, as any transfer is. Using a fresh address keeps it unconnected to anything else.
- The lock, the result and the claim are public events, so anyone can see that a lot sold and when. The price, the bids and
  the people stay private.
- Dark Vault's server is trusted to sign the result the proof shows, as it is trusted to decide the auction. The proof of the
  result (the highest sealed bid won) is still published and checked in every browser. The server can't send the lot anywhere
  but to an address a bidder sealed.
- Fee-on-transfer tokens would lock less than the listing says. Use plain ERC-20s.
- Testnets only, like the rest of Dark Vault.

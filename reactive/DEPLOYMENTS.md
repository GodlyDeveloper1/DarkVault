# Deployments and a full sale, on testnets

Deployed 2 December 2026, then one complete sale run end to end through Dark Vault.

## Contracts

| Contract | Chain | Address | Deploy transaction |
|---|---|---|---|
| VaultReactor | Reactive Lasna (5318007) | [`0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc`](https://lasna.reactscan.net/address/0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc) | `0xe904b0fd7dfdde78fc3c285f8aebe931765edbf0f5480a1b805e3c47d072dec2` |
| VaultOutcomes | Base Sepolia (84532) | [`0x6ab7dba0ace37cb32c85b65cce219662327aaecc`](https://sepolia.basescan.org/address/0x6ab7dba0ace37cb32c85b65cce219662327aaecc) | [`0xb94bc847…18f9ec`](https://sepolia.basescan.org/tx/0xb94bc847c0936fa8bab50d2fb890a19717013fa5ff4759531ddfe4dd6618f9ec) |
| LotLocker | Base Sepolia (84532) | [`0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc`](https://sepolia.basescan.org/address/0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc) | [`0x2dc833a6…77a3e1`](https://sepolia.basescan.org/tx/0x2dc833a69d3101cda821cce2318596f9a5485cd3562033e49a1f198cb577a3e1) |
| LotLocker | Ethereum Sepolia (11155111) | [`0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc`](https://sepolia.etherscan.io/address/0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc) | [`0x5e2ebaed…3ba0`](https://sepolia.etherscan.io/tx/0x5e2ebaeda348ee743546bdacff7ecce049f24b0ef7441949ec7ef663913a3ba0) |
| DemoNFT | Base Sepolia (84532) | [`0x4421b856da7458cee580e63493747d349d97f32f`](https://sepolia.basescan.org/address/0x4421b856da7458cee580e63493747d349d97f32f) | [`0x80d9eed4…9801`](https://sepolia.basescan.org/tx/0x80d9eed4978de3832ab20544be57be50a628ded0f7d4ad2b042dedd3e3c39801) |

The reactor and both lockers share an address because each was the deployer's first contract on its chain.

`setReactor` on each receiver:

- LotLocker on Base: [`0x27faf692…1ade6`](https://sepolia.basescan.org/tx/0x27faf6929fb420fd36ed3070c0503536f3047ab8ff6f52ba4a643425d5e1ade6)
- LotLocker on Ethereum: [`0xb9b7b1b0…c7e1`](https://sepolia.etherscan.io/tx/0xb9b7b1b0ae9e7dfb9474ffe207368405c817dbd29fc8dc8bbeaf92ed54a0c7e1)
- VaultOutcomes: [`0x0f27b3bc…8848`](https://sepolia.basescan.org/tx/0x0f27b3bc019000fc99999f94bacf588c73bc80e45b84b3b9839c86b913df8848)

Dark Vault's reporter (the key the server signs results with): `0x27a23ee5b9eaa4e357b9b8f53e500547cfcd9c9a`.

## One sale, every step

The lot is DemoNFT #1, sold in a sealed-bid auction with two bids (0.02 and 0.015 TAZ). The higher bid won. Each bid sealed
a fresh receiving address; the winner's was `0xE70F0cAE430E65Df21dFcce63C653393b44e84f2`, which nothing on chain
mentioned until the claim. Lot key: `0xf630d5f4af800d020d99401542af6dac8d593a0fe000910ca3240c56f0a29c8a`.

| # | Step | Kind | Chain | Transaction |
|---|---|---|---|---|
| 1 | Seller locks the NFT (`LotLocker.lock`) | Origin | Base Sepolia | [`0x7e2a2cbd…2793`](https://sepolia.basescan.org/tx/0x7e2a2cbde19c0900ebe242cef4363f849a8147bc4caa3b0063e69cdc00bd2793) |
| 2 | VaultReactor reacts: lot Locked | Reactive | Reactive Lasna | `0xd78a4d47536243699499c8d8c0388c4d33ad16482a6a44573e4f867733b0388d` |
| 3 | `VaultOutcomes.confirmLocked` callback: Dark Vault opens bidding | Destination | Base Sepolia | [`0x32fe07e5…7be9`](https://sepolia.basescan.org/tx/0x32fe07e5bd3e70ae6ecdd940676c2b032fa1b0d264576cc8f449cf3c8f557be9) |
| 4 | Signed result relayed (`VaultOutcomes.relay`) | Origin | Base Sepolia | [`0x08c66282…c0ed`](https://sepolia.basescan.org/tx/0x08c66282ef75d324d4561a61d263b4d24949d36e5bfca0d0ccedd5c0ddd3c0ed) |
| 5 | VaultReactor reacts: lot Decided | Reactive | Reactive Lasna | `0xe5789d56586f1c03e0c8b6fc380d259bc805c9ed41afc2c00b15d71ddeadb66d` |
| 6 | `LotLocker.settle` callback: claim opened for the winner's hash | Destination | Base Sepolia | [`0x0b893506…4d0b`](https://sepolia.basescan.org/tx/0x0b89350692bea77a63d44ab2539063617375b66586d8d2e38068ad552fd34d0b) |
| 7 | Claim (`LotLocker.claim`), sent from an account that is not the winner's | Origin | Base Sepolia | [`0x32a31c93…7dd3`](https://sepolia.basescan.org/tx/0x32a31c9398e884d11d2b184a78b6d13462f9b58d36091fd6bee67168a8537dd3) |
| 8 | VaultReactor reacts: lot Claimed | Reactive | Reactive Lasna | `0x3e4164fec2f8e9d72a3db3b6ae17e0e78086e0576f6b46dc9945ed6fcbe0dbc0` |
| 9 | `VaultOutcomes.confirmClaimed` callback: Dark Vault pays the seller | Destination | Base Sepolia | [`0xd777e766…5759`](https://sepolia.basescan.org/tx/0xd777e7665ad3bddd5ea71da92302f0a98ca1e9f41b5c0d234d8b5f22839e5759) |

Reactive's three reactions each landed their callback about 1 second after the event (6 to 8 Base Sepolia blocks at
200 ms each). The
Lasna transactions can be looked up on [lasna.reactscan.net](https://lasna.reactscan.net/address/0x60de1339ce16ce48d94db13e0a30b2a10f5c82bc).

Also checked during the run:

- Before the claim, the same `claim` call naming a different receiver (with the right salt) was refused with `WrongClaim`.
- After step 9, NFT #1's owner is the winner's sealed address, and Dark Vault moved the auction to settled, with the
  price released to the seller (on the Zcash side, here the stand-in signer).
- The losing bidder's view never received a signed result, and their receiving address never left their browser.

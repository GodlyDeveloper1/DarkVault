// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "../lib/reactive-lib-omni/src/interfaces/IPayable.sol";
import { ReactiveCallback } from "./ReactiveCallback.sol";

/**
 * Where Dark Vault's results for onchain lots land, on one EVM chain (Base Sepolia).
 *
 * An onchain lot is an NFT or tokens a seller locks in a LotLocker, on any
 * chain the VaultReactor watches, and sells in a sealed auction (or a deal) on
 * Zcash. Nothing here says who bid, how much, who won or what was paid.
 *
 *  - `relay`: the result of one lot, signed by the Dark Vault site and sent by
 *    anyone (the winner, the seller, a stranger: it does not matter who). It
 *    carries a claim hash and nothing else: `keccak256(lotKey, to, salt)`,
 *    made in the winner's browser when they bid. Neither the address nor the
 *    salt is ever shown to the site or to the chain until the claim.
 *    A lot takes one result, ever, and only before the signature runs out.
 *  - `confirmLocked`, `confirmClaimed`: callbacks from the VaultReactor, saying
 *    what happened on the lot's own chain. The Dark Vault server reads them
 *    here, from this one chain, to open the auction and to pay the seller.
 */
contract VaultOutcomes is ReactiveCallback {
    error Expired();
    error AlreadyDecided();
    error BadSignature();
    error BadKind();

    uint8 public constant TO_WINNER = 1;
    uint8 public constant TO_SELLER = 2;

    /// The site's EVM signing key. It holds no money; it only signs results.
    address public immutable reporter;

    struct Lot {
        uint256 lockedOn; // chain id of the LotLocker that holds it, once the VaultReactor says so
        bytes32 assetHash; // keccak256(token, kind, value) of what was locked
        bytes32 claimHash; // the result
        uint8 kind; // TO_WINNER or TO_SELLER
        uint64 relayedAt;
        uint64 claimedAt; // the asset left the locker, as the VaultReactor reports
    }

    mapping(bytes32 => Lot) public lots;

    event OutcomeRelayed(bytes32 indexed lotKey, bytes32 claimHash, uint8 kind);
    event LockConfirmed(bytes32 indexed lotKey, uint256 chainId, bytes32 assetHash);
    event ClaimConfirmed(bytes32 indexed lotKey, uint8 kind);

    constructor(IPayable callbackProxy_, address reporter_) payable ReactiveCallback(callbackProxy_) {
        reporter = reporter_;
    }

    bytes32 public constant OUTCOME_TAG = keccak256("DarkVault.outcome.v1");

    /// What the site signs for one result. Bound to this chain and this contract.
    function digest(bytes32 lotKey, bytes32 claimHash, uint8 kind, uint64 validUntil) public view returns (bytes32) {
        return keccak256(abi.encode(OUTCOME_TAG, block.chainid, address(this), lotKey, claimHash, kind, validUntil));
    }

    function relay(bytes32 lotKey, bytes32 claimHash, uint8 kind, uint64 validUntil, uint8 v, bytes32 r, bytes32 s) external {
        if (kind != TO_WINNER && kind != TO_SELLER) revert BadKind();
        if (block.timestamp > validUntil) revert Expired();
        Lot storage lot = lots[lotKey];
        if (lot.relayedAt != 0) revert AlreadyDecided();
        // Low s only, so a signature has exactly one valid form.
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert BadSignature();
        address signer = ecrecover(digest(lotKey, claimHash, kind, validUntil), v, r, s);
        if (signer == address(0) || signer != reporter) revert BadSignature();
        lot.claimHash = claimHash;
        lot.kind = kind;
        lot.relayedAt = uint64(block.timestamp);
        emit OutcomeRelayed(lotKey, claimHash, kind);
    }

    /// Callback: the lot is held by the LotLocker on `chainId`.
    function confirmLocked(address sender, bytes32 lotKey, uint256 chainId, bytes32 assetHash) external fromReactor(sender) {
        Lot storage lot = lots[lotKey];
        if (lot.lockedOn != 0) return;
        lot.lockedOn = chainId;
        lot.assetHash = assetHash;
        emit LockConfirmed(lotKey, chainId, assetHash);
    }

    /// Callback: the asset has left the locker, to the winner or back to the seller.
    function confirmClaimed(address sender, bytes32 lotKey, uint8 kind) external fromReactor(sender) {
        Lot storage lot = lots[lotKey];
        if (lot.claimedAt != 0) return;
        lot.claimedAt = uint64(block.timestamp);
        emit ClaimConfirmed(lotKey, kind);
    }
}

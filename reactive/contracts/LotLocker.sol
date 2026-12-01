// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "../lib/reactive-lib-omni/src/interfaces/IPayable.sol";
import { ReactiveCallback } from "./ReactiveCallback.sol";

interface IERC721Like {
    function transferFrom(address from, address to, uint256 tokenId) external;
}

interface IERC20Like {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

/**
 * Holds the onchain lots of Dark Vault auctions, one LotLocker per chain.
 *
 * A seller locks an NFT or tokens under the lot key their browser made at
 * listing. From then on only the VaultReactor decides where it goes, and only
 * once the auction's result has been relayed to VaultOutcomes:
 *
 *  - to the winner: the claim hash is set here, and anyone can then call
 *    `claim` with the address and salt behind it. The asset can only go to
 *    that address, so it doesn't matter who sends the transaction.
 *  - back to the seller (unsold, or the winner was refunded): sent at once.
 *
 * If no result has arrived 30 days after locking, the seller can take the
 * asset back, so nothing is trapped if the site or the Reactive Network stops.
 */
contract LotLocker is ReactiveCallback {
    error UnknownLot();
    error LotTaken();
    error BadKind();
    error WrongClaim();
    error NotSeller();
    error TooEarly();
    error TokenFailed();

    uint8 public constant ERC721 = 1;
    uint8 public constant ERC20 = 2;
    uint8 public constant TO_WINNER = 1;
    uint8 public constant TO_SELLER = 2;
    uint256 public constant RECLAIM_AFTER = 30 days;

    struct Lot {
        address seller;
        address token;
        uint8 tokenKind;
        uint256 value; // token id (ERC721) or amount (ERC20)
        uint64 lockedAt;
        bytes32 claimHash; // set when the result is "to the winner"
        bool done; // the asset has left
    }

    mapping(bytes32 => Lot) public lots;

    event LotLocked(bytes32 indexed lotKey, bytes32 assetHash, address token, uint8 tokenKind, uint256 value);
    event ClaimOpened(bytes32 indexed lotKey);
    event LotClaimed(bytes32 indexed lotKey, uint8 kind);

    constructor(IPayable callbackProxy_) payable ReactiveCallback(callbackProxy_) {}

    function assetHash(address token, uint8 tokenKind, uint256 value) public pure returns (bytes32) {
        return keccak256(abi.encode(token, tokenKind, value));
    }

    /// What a winner's browser commits to when it bids. Only `to` can receive the lot.
    function claimHashOf(bytes32 lotKey, address to, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(lotKey, to, salt));
    }

    function lock(bytes32 lotKey, address token, uint8 tokenKind, uint256 value) external {
        if (lots[lotKey].seller != address(0)) revert LotTaken();
        if (tokenKind != ERC721 && tokenKind != ERC20) revert BadKind();
        lots[lotKey] = Lot(msg.sender, token, tokenKind, value, uint64(block.timestamp), bytes32(0), false);
        _pull(token, tokenKind, msg.sender, value);
        emit LotLocked(lotKey, assetHash(token, tokenKind, value), token, tokenKind, value);
    }

    /// Callback from the VaultReactor, once the result is on VaultOutcomes.
    function settle(address sender, bytes32 lotKey, bytes32 claimHash, uint8 kind) external fromReactor(sender) {
        Lot storage lot = lots[lotKey];
        // A callback is never worth reverting over: the reactor sends each one once.
        if (lot.seller == address(0) || lot.done || lot.claimHash != bytes32(0)) return;
        if (kind == TO_WINNER) {
            lot.claimHash = claimHash;
            emit ClaimOpened(lotKey);
        } else if (kind == TO_SELLER) {
            _release(lotKey, lot, lot.seller, TO_SELLER);
        }
    }

    /// Anyone may send this. The lot goes to `to`, and only if the result named it.
    function claim(bytes32 lotKey, address to, bytes32 salt) external {
        Lot storage lot = lots[lotKey];
        if (lot.seller == address(0)) revert UnknownLot();
        if (lot.done || lot.claimHash == bytes32(0) || claimHashOf(lotKey, to, salt) != lot.claimHash) revert WrongClaim();
        _release(lotKey, lot, to, TO_WINNER);
    }

    /// The way out if no result ever arrives.
    function reclaim(bytes32 lotKey) external {
        Lot storage lot = lots[lotKey];
        if (msg.sender != lot.seller) revert NotSeller();
        if (lot.done || lot.claimHash != bytes32(0)) revert LotTaken();
        if (block.timestamp < lot.lockedAt + RECLAIM_AFTER) revert TooEarly();
        _release(lotKey, lot, lot.seller, TO_SELLER);
    }

    function _release(bytes32 lotKey, Lot storage lot, address to, uint8 kind) private {
        lot.done = true;
        if (lot.tokenKind == ERC721) {
            IERC721Like(lot.token).transferFrom(address(this), to, lot.value);
        } else {
            _call(lot.token, abi.encodeCall(IERC20Like.transfer, (to, lot.value)));
        }
        emit LotClaimed(lotKey, kind);
    }

    function _pull(address token, uint8 tokenKind, address from, uint256 value) private {
        if (tokenKind == ERC721) {
            IERC721Like(token).transferFrom(from, address(this), value);
        } else {
            _call(token, abi.encodeCall(IERC20Like.transferFrom, (from, address(this), value)));
        }
    }

    /// ERC-20 calls that also work with tokens that return nothing.
    function _call(address token, bytes memory data) private {
        if (token.code.length == 0) revert TokenFailed();
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenFailed();
    }
}

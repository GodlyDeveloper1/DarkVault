// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "../lib/reactive-lib-omni/src/interfaces/ISystemContract.sol";
import { AbstractReactive } from "../lib/reactive-lib-omni/src/base/AbstractReactive.sol";

/**
 * The reactive contract, on the Reactive Network. It joins Dark Vault's
 * results on one chain to the lots held on others, with no server and no
 * keeper in between, and it keeps each lot's state for as long as it takes.
 *
 *   LotLocker (any watched chain)          VaultOutcomes (Base)
 *        │ LotLocked ───────────────▶ react ──▶ confirmLocked      (the auction may open)
 *        │                                  OutcomeRelayed ◀── relay (signed result)
 *   settle ◀──────────────────────── react ◀┘
 *        │ LotClaimed ──────────────▶ react ──▶ confirmClaimed     (the seller is paid)
 *
 * Per lot it remembers where the lot is and how far it has gone, and moves it
 * one step at a time, in order, once each. A result that arrives for a lot it
 * has never seen locked is ignored; so is anything said twice.
 */
contract VaultReactor is AbstractReactive {
    error NotOwner();
    error BadConfig();

    uint64 private constant CALLBACK_GAS = 400_000;

    // keccak256 of the event signatures it listens to.
    uint256 public constant LOT_LOCKED = uint256(keccak256("LotLocked(bytes32,bytes32,address,uint8,uint256)"));
    uint256 public constant LOT_CLAIMED = uint256(keccak256("LotClaimed(bytes32,uint8)"));
    uint256 public constant OUTCOME_RELAYED = uint256(keccak256("OutcomeRelayed(bytes32,bytes32,uint8)"));

    enum Stage { None, Locked, Decided, Claimed }

    struct Lot {
        Stage stage;
        uint256 chainId; // where the lot is held
        address locker;
        bytes32 assetHash;
        uint8 kind; // the result: 1 to the winner, 2 back to the seller
    }

    address public immutable owner;
    uint256 public immutable outcomesChainId;
    address public immutable outcomes;

    uint256[] public lockerChainIds;
    address[] public lockers;
    mapping(uint256 => address) public lockerOn;

    mapping(bytes32 => Lot) public lots;

    /// For the explorer: each step this contract took, and each it refused.
    event Step(bytes32 indexed lotKey, Stage stage, uint256 chainId);
    event Ignored(bytes32 indexed lotKey, uint256 topic0, uint256 chainId);

    constructor(uint256 outcomesChainId_, address outcomes_, uint256[] memory lockerChainIds_, address[] memory lockers_) payable {
        if (lockerChainIds_.length == 0 || lockerChainIds_.length != lockers_.length) revert BadConfig();
        owner = msg.sender;
        outcomesChainId = outcomesChainId_;
        outcomes = outcomes_;
        for (uint256 i = 0; i < lockers_.length; i++) {
            if (lockerOn[lockerChainIds_[i]] != address(0)) revert BadConfig();
            lockerOn[lockerChainIds_[i]] = lockers_[i];
        }
        lockerChainIds = lockerChainIds_;
        lockers = lockers_;
        _subscribeAll(true);
    }

    function react(LogRecord calldata log_) external onlySystem {
        bytes32 lotKey = bytes32(log_.topic1);
        if (log_.chainId == outcomesChainId && log_.contractAddress == outcomes && log_.topic0 == OUTCOME_RELAYED) {
            _onOutcome(lotKey, log_);
        } else if (lockerOn[log_.chainId] == log_.contractAddress && log_.contractAddress != address(0)) {
            if (log_.topic0 == LOT_LOCKED) _onLocked(lotKey, log_);
            else if (log_.topic0 == LOT_CLAIMED) _onClaimed(lotKey, log_);
            else emit Ignored(lotKey, log_.topic0, log_.chainId);
        } else {
            emit Ignored(lotKey, log_.topic0, log_.chainId);
        }
    }

    function _onLocked(bytes32 lotKey, LogRecord calldata log_) private {
        Lot storage lot = lots[lotKey];
        // The first lock under a key is the lot. A second, on another chain, is not.
        if (lot.stage != Stage.None) {
            emit Ignored(lotKey, log_.topic0, log_.chainId);
            return;
        }
        (bytes32 assetHash,,,) = abi.decode(log_.data, (bytes32, address, uint8, uint256));
        lot.stage = Stage.Locked;
        lot.chainId = log_.chainId;
        lot.locker = log_.contractAddress;
        lot.assetHash = assetHash;
        _callback(
            outcomesChainId,
            outcomes,
            abi.encodeWithSignature("confirmLocked(address,bytes32,uint256,bytes32)", address(0), lotKey, log_.chainId, assetHash)
        );
        emit Step(lotKey, Stage.Locked, log_.chainId);
    }

    function _onOutcome(bytes32 lotKey, LogRecord calldata log_) private {
        Lot storage lot = lots[lotKey];
        if (lot.stage != Stage.Locked) {
            emit Ignored(lotKey, log_.topic0, log_.chainId);
            return;
        }
        (bytes32 claimHash, uint8 kind) = abi.decode(log_.data, (bytes32, uint8));
        lot.stage = Stage.Decided;
        lot.kind = kind;
        _callback(
            lot.chainId,
            lot.locker,
            abi.encodeWithSignature("settle(address,bytes32,bytes32,uint8)", address(0), lotKey, claimHash, kind)
        );
        emit Step(lotKey, Stage.Decided, lot.chainId);
    }

    function _onClaimed(bytes32 lotKey, LogRecord calldata log_) private {
        Lot storage lot = lots[lotKey];
        // Only from the locker that holds this lot, and only after a result:
        // a seller who takes a lot back after 30 days is not a delivery.
        if (lot.stage != Stage.Decided || lot.chainId != log_.chainId || lot.locker != log_.contractAddress) {
            emit Ignored(lotKey, log_.topic0, log_.chainId);
            return;
        }
        uint8 kind = abi.decode(log_.data, (uint8));
        lot.stage = Stage.Claimed;
        _callback(
            outcomesChainId,
            outcomes,
            abi.encodeWithSignature("confirmClaimed(address,bytes32,uint8)", address(0), lotKey, kind)
        );
        emit Step(lotKey, Stage.Claimed, log_.chainId);
    }

    function _callback(uint256 chainId, address recipient, bytes memory payload) private {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({ chainId: chainId, recipient: recipient, gasLimit: CALLBACK_GAS, payload: payload })
        );
    }

    function _subscribeAll(bool on) private {
        _sub(on, outcomesChainId, outcomes, OUTCOME_RELAYED);
        for (uint256 i = 0; i < lockers.length; i++) {
            _sub(on, lockerChainIds[i], lockers[i], LOT_LOCKED);
            _sub(on, lockerChainIds[i], lockers[i], LOT_CLAIMED);
        }
    }

    function _sub(bool on, uint256 chainId, address target, uint256 topic0) private {
        if (on) SYSTEM.subscribe(chainId, target, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        else SYSTEM.unsubscribe(chainId, target, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function pause() external onlyOwner {
        _subscribeAll(false);
    }

    function resume() external payable onlyOwner {
        _coverDebt();
        _subscribeAll(true);
    }

    function coverDebt() external {
        _coverDebt();
    }

    function lockerCount() external view returns (uint256) {
        return lockers.length;
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "../lib/reactive-lib-omni/src/interfaces/IPayable.sol";
import { AbstractPayer } from "../lib/reactive-lib-omni/src/base/AbstractPayer.sol";

/**
 * A contract that takes callbacks from one reactive contract (the VaultReactor)
 * through a chain's callback proxy.
 *
 * Reactive's own AbstractCallback fixes the reactive contract's address at
 * deployment. Ours is deployed on Reactive after the contracts it watches, so
 * the address is set here once, afterwards, by whoever deployed this contract,
 * and can never be changed. Until it is set, every callback is refused.
 *
 * A callback is accepted only when both hold:
 *  - it comes through the callback proxy (`onlyServiceProvider`), and
 *  - the address the proxy wrote into its first argument is the VaultReactor.
 */
abstract contract ReactiveCallback is AbstractPayer {
    error NotReactor(address sender);
    error NotDeployer();
    error ReactorAlreadySet();

    event ReactorSet(address reactor);

    address public immutable deployer;
    /// The VaultReactor on the Reactive Network, the only sender whose callbacks count.
    address public reactor;

    constructor(IPayable callbackProxy_) AbstractPayer(callbackProxy_) {
        deployer = msg.sender;
    }

    function setReactor(address reactor_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (reactor != address(0)) revert ReactorAlreadySet();
        reactor = reactor_;
        emit ReactorSet(reactor_);
    }

    modifier fromReactor(address sender_) {
        _onlyServiceProvider();
        if (sender_ == address(0) || sender_ != reactor) revert NotReactor(sender_);
        _;
    }

    /// Settles what this contract owes the callback proxy, from its own balance.
    function coverDebt() external {
        _coverDebt();
    }
}

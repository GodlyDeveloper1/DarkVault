// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "../../lib/reactive-lib-omni/src/interfaces/ISystemContract.sol";

/// Stands in for the Reactive system contract (0x8888…) in tests: it records
/// subscriptions and callback requests as events, and bills nothing.
contract MockSystem {
    event Subscribed(address who, uint256 chainId, address target, uint256 topic0);
    event Unsubscribed(address who, uint256 chainId, address target, uint256 topic0);
    event CallbackRequested(address who, uint256 chainId, address recipient, uint64 gasLimit, bytes payload);

    function subscribe(uint256 chainId, address target, uint256 topic0, uint256, uint256, uint256) external {
        emit Subscribed(msg.sender, chainId, target, topic0);
    }

    function unsubscribe(uint256 chainId, address target, uint256 topic0, uint256, uint256, uint256) external {
        emit Unsubscribed(msg.sender, chainId, target, topic0);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory c) external {
        emit CallbackRequested(msg.sender, c.chainId, c.recipient, c.gasLimit, c.payload);
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable {}
}

contract MockNFT {
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public getApproved;

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function approve(address to, uint256 id) external {
        require(ownerOf[id] == msg.sender, "not owner");
        getApproved[id] = to;
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from, "wrong from");
        require(msg.sender == from || getApproved[id] == msg.sender, "not allowed");
        ownerOf[id] = to;
        delete getApproved[id];
    }
}

/// An ERC-20 whose transfers return nothing, like USDT.
contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 n) external {
        balanceOf[to] += n;
    }

    function approve(address s, uint256 n) external {
        allowance[msg.sender][s] = n;
    }

    function transfer(address to, uint256 n) external {
        balanceOf[msg.sender] -= n;
        balanceOf[to] += n;
    }

    function transferFrom(address f, address to, uint256 n) external {
        allowance[f][msg.sender] -= n;
        balanceOf[f] -= n;
        balanceOf[to] += n;
    }
}

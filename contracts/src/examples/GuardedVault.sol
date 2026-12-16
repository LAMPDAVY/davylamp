// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyGuard} from "../guard/DavyGuard.sol";
import {IDavyLampSignal} from "../interfaces/IDavyLampSignal.sol";

/// @title GuardedVault
/// @notice Example only, not audited, not for deployment: an ETH vault that switches to a quantum-safe exit
///         when the Davy Lamp trips.
/// @dev Normal withdrawals are authorised by msg.sender, that is by an ECDSA key. Once threat level 1 is
///      reached such keys may be forgeable, so ordinary withdrawals stop and only the recovery path remains.
///      At deposit time each user commits to `keccak256(secret, destination)`. Recovery reveals the secret and
///      pays only to the committed destination, so a front-runner who copies the secret from the mempool can
///      only send the funds where the owner already chose. Hash preimages are not weakened by Shor's
///      algorithm. Recovery stays open while the threat is below 1, so a user who loses their key early can
///      still use it.
contract GuardedVault is DavyGuard {
    uint8 public constant LIMIT = 1;

    mapping(address => uint256) public balanceOf;
    mapping(address => bytes32) public recoveryOf;

    event Deposited(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, address indexed to, uint256 amount);
    event Recovered(address indexed user, address indexed to, uint256 amount);

    error NoRecovery();
    error WrongSecret();
    error TransferFailed();

    constructor(IDavyLampSignal signal, uint256 maxAge) DavyGuard(signal, maxAge) {}

    /// @param recovery keccak256(abi.encode(secret, destination)); required on the first deposit.
    function deposit(bytes32 recovery) external payable whenThreatBelow(LIMIT) {
        if (recovery != bytes32(0)) recoveryOf[msg.sender] = recovery;
        if (recoveryOf[msg.sender] == bytes32(0)) revert NoRecovery();
        balanceOf[msg.sender] += msg.value;
        emit Deposited(msg.sender, msg.value);
    }

    function withdraw(address to, uint256 amount) external whenThreatBelow(LIMIT) {
        balanceOf[msg.sender] -= amount;
        emit Withdrawn(msg.sender, to, amount);
        _send(to, amount);
    }

    /// @notice Callable by anyone who knows the secret; the funds go only to the committed destination.
    function recover(address user, bytes32 secret, address destination) external {
        bytes32 r = recoveryOf[user];
        if (r == bytes32(0)) revert NoRecovery();
        if (keccak256(abi.encode(secret, destination)) != r) revert WrongSecret();
        uint256 amount = balanceOf[user];
        balanceOf[user] = 0;
        // A revealed secret is spent: clear it so it cannot be replayed after a new deposit.
        recoveryOf[user] = bytes32(0);
        emit Recovered(user, destination, amount);
        _send(destination, amount);
    }

    function _send(address to, uint256 amount) private {
        // The destination is the caller's choice for their own funds, or the committed recovery address.
        // forge-lint: disable-next-line(arbitrary-send-eth)
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

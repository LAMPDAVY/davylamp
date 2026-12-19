// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The parts of OP Stack's CrossDomainMessenger (L1 and L2 sides) that Davy uses.
interface ICrossDomainMessenger {
    /// @notice Sends `message` to `target` on the other chain, executed with at least `minGasLimit` gas.
    function sendMessage(address target, bytes calldata message, uint32 minGasLimit) external payable;

    /// @notice During a relayed call, the address that sent the message on the other chain; reverts otherwise.
    function xDomainMessageSender() external view returns (address);
}

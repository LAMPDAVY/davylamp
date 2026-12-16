// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @notice The part of Arbitrum Nitro's delayed Inbox that the relay uses. Arbitrum One and Robinhood Chain
///         (an Arbitrum Orbit chain with ETH for gas) share it.
interface IArbitrumInbox {
    /// @dev msg.value must cover maxSubmissionCost + l2CallValue + gasLimit * maxFeePerGas. Refund addresses
    ///      that are L1 contracts are aliased by the Inbox.
    function createRetryableTicket(
        address to,
        uint256 l2CallValue,
        uint256 maxSubmissionCost,
        address excessFeeRefundAddress,
        address callValueRefundAddress,
        uint256 gasLimit,
        uint256 maxFeePerGas,
        bytes calldata data
    ) external payable returns (uint256);

    function calculateRetryableSubmissionFee(uint256 dataLength, uint256 baseFee) external view returns (uint256);
}

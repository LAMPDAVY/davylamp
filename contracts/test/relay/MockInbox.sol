// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IArbitrumInbox} from "../../src/relay/IArbitrumInbox.sol";

/// @dev Records retryable tickets instead of sending them. Checks value the way Nitro's Inbox does.
contract MockInbox is IArbitrumInbox {
    struct Ticket {
        address from;
        address to;
        uint256 l2CallValue;
        uint256 maxSubmissionCost;
        address excessFeeRefundAddress;
        address callValueRefundAddress;
        uint256 gasLimit;
        uint256 maxFeePerGas;
        uint256 value;
        bytes data;
    }

    Ticket[] internal tickets;

    error InsufficientValue(uint256 expected, uint256 actual);

    function createRetryableTicket(
        address to,
        uint256 l2CallValue,
        uint256 maxSubmissionCost,
        address excessFeeRefundAddress,
        address callValueRefundAddress,
        uint256 gasLimit,
        uint256 maxFeePerGas,
        bytes calldata data
    ) external payable returns (uint256) {
        uint256 expected = maxSubmissionCost + l2CallValue + gasLimit * maxFeePerGas;
        if (msg.value < expected) revert InsufficientValue(expected, msg.value);
        tickets.push(
            Ticket(
                msg.sender,
                to,
                l2CallValue,
                maxSubmissionCost,
                excessFeeRefundAddress,
                callValueRefundAddress,
                gasLimit,
                maxFeePerGas,
                msg.value,
                data
            )
        );
        return tickets.length;
    }

    function calculateRetryableSubmissionFee(uint256 dataLength, uint256 baseFee) external pure returns (uint256) {
        return (1400 + 6 * dataLength) * baseFee;
    }

    function ticket(uint256 id) external view returns (Ticket memory) {
        return tickets[id - 1];
    }

    function ticketCount() external view returns (uint256) {
        return tickets.length;
    }
}

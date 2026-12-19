// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampSignal} from "../interfaces/IDavyLampSignal.sol";
import {DavyLampMirrorBase} from "../mirrors/DavyLampMirrorBase.sol";
import {IArbitrumInbox} from "./IArbitrumInbox.sol";

/// @title DavyLampArbitrumRelay
/// @notice Sends the Davy Lamp's current levels from Ethereum to one Arbitrum-family L2 mirror. Anyone can
///         call `relay` and pays the L2 fees; there is no owner and nothing to configure after deployment.
/// @dev The relay reads the lamp itself, so a caller chooses only fees, never content. One relay serves one
///      L2: deploy one for Arbitrum One and one for Robinhood Chain. The mirror's address must be known at
///      deployment, so mirror and relay are deployed at precomputed (CREATE2) addresses.
contract DavyLampArbitrumRelay {
    IDavyLampSignal public immutable LAMP;
    IArbitrumInbox public immutable INBOX;
    address public immutable MIRROR;

    event Relayed(uint256 indexed ticketId, uint8 threatLevel, uint8 warningLevel, uint64 lastChange);

    error ZeroAddress();

    constructor(IDavyLampSignal lamp, IArbitrumInbox inbox, address mirror) {
        if (address(lamp) == address(0) || address(inbox) == address(0) || mirror == address(0)) {
            revert ZeroAddress();
        }
        LAMP = lamp;
        INBOX = inbox;
        MIRROR = mirror;
    }

    /// @notice Calldata the mirror receives, for fee estimation (its length sets the submission fee).
    function payload() public view returns (bytes memory) {
        return abi.encodeCall(
            DavyLampMirrorBase.update,
            // uint64 holds timestamps for billions of years.
            // forge-lint: disable-next-line(unsafe-typecast)
            (LAMP.threatLevel(), LAMP.warningLevel(), LAMP.lastChange(), uint64(block.timestamp))
        );
    }

    /// @notice Push the lamp's levels to the mirror. Send enough ETH for
    ///         maxSubmissionCost + gasLimit * maxFeePerGas; the Inbox refunds any excess to the caller on L2.
    /// @return ticketId The retryable ticket id. If it does not auto-redeem, anyone can redeem it on L2.
    function relay(uint256 maxSubmissionCost, uint256 gasLimit, uint256 maxFeePerGas)
        external
        payable
        returns (uint256 ticketId)
    {
        bytes memory data = payload();
        ticketId = INBOX.createRetryableTicket{value: msg.value}(
            MIRROR, 0, maxSubmissionCost, msg.sender, msg.sender, gasLimit, maxFeePerGas, data
        );
        // The ticket id exists only after the call; the Inbox is the rollup's own contract.
        // slither-disable-start reentrancy-events
        // forge-lint: disable-next-line(reentrancy-events)
        emit Relayed(ticketId, LAMP.threatLevel(), LAMP.warningLevel(), LAMP.lastChange());
        // slither-disable-end reentrancy-events
    }
}

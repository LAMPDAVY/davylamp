// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampMirror} from "../interfaces/IDavyLampMirror.sol";

/// @title DavyLampMirror
/// @notice The Davy Lamp's levels on an Arbitrum-family L2 (Arbitrum One, Robinhood Chain), delivered from
///         Ethereum by the chain's own retryable tickets. No owner, no upgrade path.
/// @dev Only the aliased address of the L1 relay can update it, so the mirror is exactly as trustworthy as the
///      rollup's canonical messaging. Retryable tickets can arrive late or out of order, so every field only
///      moves forward: an older message can never lower a level or make the mirror look fresher.
///      Integrators should check freshness: `observedAt` is the Ethereum time at which the relayed state was
///      read. A mirror nobody relays to stays at its last level, which is safe for a level that only rises but
///      can hide a recent trip; `isFresh` lets a reader require a recent observation.
contract DavyLampMirror is IDavyLampMirror {
    /// @dev Arbitrum adds this offset to the address of an L1 contract that sends a message to L2.
    uint160 internal constant ALIAS_OFFSET = uint160(0x1111000000000000000000000000000000001111);

    /// @notice The L1 relay, as it appears on L2 after aliasing.
    address public immutable L1_RELAY_ALIAS;
    /// @notice The L1 relay's own address, for reference.
    address public immutable L1_RELAY;

    uint8 public threatLevel;
    uint8 public warningLevel;
    uint64 public lastChange;
    /// @notice Latest Ethereum timestamp at which a relayed state was read.
    uint64 public observedAt;
    /// @notice L2 timestamp of the latest accepted update.
    uint64 public receivedAt;

    event Updated(uint8 threatLevel, uint8 warningLevel, uint64 lastChange, uint64 observedAt);

    error NotRelay();
    error ZeroAddress();

    constructor(address l1Relay) {
        if (l1Relay == address(0)) revert ZeroAddress();
        L1_RELAY = l1Relay;
        unchecked {
            L1_RELAY_ALIAS = address(uint160(l1Relay) + ALIAS_OFFSET);
        }
    }

    /// @notice Called by the L1 relay through a retryable ticket.
    function update(uint8 threat, uint8 warning, uint64 lampLastChange, uint64 l1ObservedAt) external {
        if (msg.sender != L1_RELAY_ALIAS) revert NotRelay();
        if (threat > threatLevel) threatLevel = threat;
        if (warning > warningLevel) warningLevel = warning;
        if (lampLastChange > lastChange) lastChange = lampLastChange;
        if (l1ObservedAt > observedAt) observedAt = l1ObservedAt;
        // uint64 holds timestamps for billions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        receivedAt = uint64(block.timestamp);
        emit Updated(threatLevel, warningLevel, lastChange, observedAt);
    }

    /// @notice Whether the levels were read on Ethereum within the last `maxAge` seconds.
    function isFresh(uint256 maxAge) external view returns (bool) {
        // Freshness is measured in hours; a few seconds of validator drift do not matter. Written as an age,
        // not as `observedAt + maxAge`, so that no maxAge can overflow and revert (found by Halmos). An L2
        // clock slightly behind Ethereum's counts as age zero.
        // slither-disable-start timestamp
        // forge-lint: disable-next-line(block-timestamp)
        return observedAt != 0 && (block.timestamp <= observedAt || block.timestamp - observedAt <= maxAge);
        // slither-disable-end timestamp
    }
}

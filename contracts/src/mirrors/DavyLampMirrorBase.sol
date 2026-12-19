// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampMirror} from "../interfaces/IDavyLampMirror.sol";

/// @title DavyLampMirrorBase
/// @notice The Davy Lamp's levels on an L2, as delivered from Ethereum by the rollup's own messaging. Each rollup
///         family has its own contract that only says who may deliver; everything else is here.
/// @dev Messages can arrive late, twice or out of order, so every field only moves forward: an older message
///      can never lower a level or make the mirror look fresher. Integrators should check freshness:
///      `observedAt` is the Ethereum time at which the relayed state was read. A mirror nobody relays to stays at
///      its last level, which is safe for a level that only rises but can hide a recent trip; `isFresh` lets a
///      reader require a recent observation. No owner, no upgrade path.
abstract contract DavyLampMirrorBase is IDavyLampMirror {
    uint8 public threatLevel;
    uint8 public warningLevel;
    uint64 public lastChange;
    /// @notice Latest Ethereum timestamp at which a relayed state was read.
    uint64 public observedAt;
    /// @notice L2 timestamp of the latest accepted delivery, informational: a late delivery of an old message
    ///         updates it too. Freshness uses `observedAt`.
    uint64 public receivedAt;

    event Updated(uint8 threatLevel, uint8 warningLevel, uint64 lastChange, uint64 observedAt);

    error NotRelay();
    error ZeroAddress();

    /// @notice Called by the L1 relay through the rollup's messaging.
    function update(uint8 threat, uint8 warning, uint64 lampLastChange, uint64 l1ObservedAt) external {
        _checkSender();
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

    /// @dev Reverts with NotRelay unless the current call is a delivery from the L1 relay.
    function _checkSender() internal view virtual;
}

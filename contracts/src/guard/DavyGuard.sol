// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampMirror} from "../interfaces/IDavyLampMirror.sol";
import {IDavyLampSignal} from "../interfaces/IDavyLampSignal.sol";

/// @title DavyGuard
/// @notice Inherit to gate functions on the Davy Lamp's threat level.
/// @dev On Ethereum point `signal` at the lamp and pass `maxAge = 0`. On an L2 point it at the mirror and pass
///      a `maxAge` comfortably longer than the relay's heartbeat (the reference keeper relays at least weekly,
///      so 14 days is a reasonable choice): a stale mirror then fails closed instead of hiding a recent trip.
///      Calls to the signal are plain external calls, so a signal that reverts or has no code also fails
///      closed. Only `threatLevel` is consulted; `warningLevel` is informational and must not gate anything.
abstract contract DavyGuard {
    IDavyLampSignal public immutable DAVY_SIGNAL;
    /// @notice Maximum age in seconds of the mirror's last Ethereum observation; 0 disables the check.
    uint256 public immutable DAVY_MAX_AGE;

    error DavyThreat(uint8 threatLevel, uint8 limit);
    error DavySignalStale();
    error DavyZeroSignal();

    constructor(IDavyLampSignal signal, uint256 maxAge) {
        if (address(signal) == address(0)) revert DavyZeroSignal();
        DAVY_SIGNAL = signal;
        DAVY_MAX_AGE = maxAge;
    }

    /// @notice Runs the function only while the threat level is below `limit` and the signal is fresh.
    /// @dev `whenThreatBelow(1)` blocks as soon as any armed rung trips.
    modifier whenThreatBelow(uint8 limit) {
        _requireThreatBelow(limit);
        _;
    }

    /// @notice Runs the function only once the threat level has reached `level`, e.g. a quantum-safe
    ///         recovery path that should open only after the lamp has tripped.
    /// @dev Needs no freshness check: levels never decrease, so an old reading at or above `level` stays true.
    // For integrators: unused inside this repository's own contracts, tested in DavyGuard.t.sol and by Halmos.
    // wake-disable-next-line unused-modifier
    modifier whenThreatAtLeast(uint8 level) {
        uint8 t = DAVY_SIGNAL.threatLevel();
        if (t < level) revert DavyThreat(t, level);
        _;
    }

    function _requireThreatBelow(uint8 limit) internal view {
        if (DAVY_MAX_AGE != 0 && !IDavyLampMirror(address(DAVY_SIGNAL)).isFresh(DAVY_MAX_AGE)) {
            revert DavySignalStale();
        }
        uint8 t = DAVY_SIGNAL.threatLevel();
        if (t >= limit) revert DavyThreat(t, limit);
    }

    /// @notice Non-reverting form, for code that degrades instead of stopping. A stale signal counts as a
    ///         threat.
    // slither-disable-next-line dead-code
    function _threatBelow(uint8 limit) internal view returns (bool) {
        if (DAVY_MAX_AGE != 0 && !IDavyLampMirror(address(DAVY_SIGNAL)).isFresh(DAVY_MAX_AGE)) return false;
        return DAVY_SIGNAL.threatLevel() < limit;
    }
}

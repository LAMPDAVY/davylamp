// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLamp} from "../interfaces/IDavyLamp.sol";

/// @title DavyLevels
/// @notice The rule by which a tripped rung moves the lamp's levels, as a pure function so it can be proven for
///         every input (test/symbolic/Symbolic.t.sol, `check_levelsRule`).
/// @dev An armed rung can only raise `threatLevel`, a warning rung only `warningLevel`, and each to the larger of
///      its current value and the rung's level: levels never fall, and the tiers never touch each other.
library DavyLevels {
    /// @return threat The threat level after the trip.
    /// @return warning The warning level after the trip.
    /// @return changed Whether either level rose.
    function next(uint8 threatNow, uint8 warningNow, IDavyLamp.Tier tier, uint8 level)
        internal
        pure
        returns (uint8 threat, uint8 warning, bool changed)
    {
        threat = threatNow;
        warning = warningNow;
        if (tier == IDavyLamp.Tier.Armed) {
            changed = level > threatNow;
            if (changed) threat = level;
        } else {
            changed = level > warningNow;
            if (changed) warning = level;
        }
    }
}

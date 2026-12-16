// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";

/// @dev A lamp whose levels a test sets directly. Used by the keeper's end-to-end test on anvil.
contract MockSignal is IDavyLampSignal {
    uint8 public threatLevel;
    uint8 public warningLevel;
    uint64 public lastChange;

    function set(uint8 threat, uint8 warning, uint64 changedAt) external {
        threatLevel = threat;
        warningLevel = warning;
        lastChange = changedAt;
    }
}

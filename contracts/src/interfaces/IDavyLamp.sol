// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampSignal} from "./IDavyLampSignal.sol";

/// @title IDavyLamp
/// @notice Read interface of the Davy Lamp on Ethereum: the signal plus the rungs behind it.
interface IDavyLamp is IDavyLampSignal {
    enum Tier {
        Warning,
        Armed
    }

    function rungCount() external view returns (uint256);

    /// @notice Whether a rung has been tripped, and in which block.
    function rungTripped(uint8 rungId) external view returns (bool tripped, uint64 blockNumber);

    event Funded(uint8 indexed rungId, address indexed funder, uint256 amount);
    event Committed(bytes32 indexed commitment, uint64 blockNumber);
    event RungTripped(uint8 indexed rungId, uint16 bits, Tier tier, address indexed solver, uint256 bounty);
    event LevelRaised(Tier indexed tier, uint8 from, uint8 to);
}

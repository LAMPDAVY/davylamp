// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title IDavyLamp
/// @notice Read interface of the Davy Lamp, a tiered quantum canary.
/// @dev Integrators should gate automatic responses on `threatLevel() >= 1`. `warningLevel` is informational:
///      its rungs are reachable classically at high cost, so it must never trigger an automatic lockdown.
interface IDavyLamp {
    enum Tier {
        Warning,
        Armed
    }

    /// @notice Highest level among tripped armed rungs: 0 (none) to 4 (secp256k1 broken). Never decreases.
    function threatLevel() external view returns (uint8);

    /// @notice Highest level among tripped warning rungs. Never decreases. Informational only.
    function warningLevel() external view returns (uint8);

    /// @notice Timestamp of the last change to either level, or of deployment if none.
    function lastChange() external view returns (uint64);

    function rungCount() external view returns (uint256);

    /// @notice Whether a rung has been tripped, and in which block.
    function rungTripped(uint8 rungId) external view returns (bool tripped, uint64 blockNumber);

    event Funded(uint8 indexed rungId, address indexed funder, uint256 amount);
    event Committed(bytes32 indexed commitment, uint64 blockNumber);
    event RungTripped(uint8 indexed rungId, uint16 bits, Tier tier, address indexed solver, uint256 bounty);
    event LevelRaised(Tier indexed tier, uint8 from, uint8 to);
}

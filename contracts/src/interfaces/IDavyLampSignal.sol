// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title IDavyLampSignal
/// @notice What integrators read, on Ethereum from the lamp itself and on an L2 from its mirror.
/// @dev Gate automatic responses on `threatLevel() >= 1`. `warningLevel` is informational: its rungs are
///      reachable classically at high cost, so it must never trigger an automatic lockdown.
interface IDavyLampSignal {
    /// @notice Highest level among tripped armed rungs: 0 (none) to 4 (secp256k1 broken). Never decreases.
    function threatLevel() external view returns (uint8);

    /// @notice Highest level among tripped warning rungs. Never decreases. Informational only.
    function warningLevel() external view returns (uint8);

    /// @notice Timestamp of the lamp's last level change on Ethereum, or of its deployment if none.
    function lastChange() external view returns (uint64);
}

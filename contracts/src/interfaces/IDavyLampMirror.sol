// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampSignal} from "./IDavyLampSignal.sol";

/// @notice The signal as served on an L2, with the age of its last observation on Ethereum.
interface IDavyLampMirror is IDavyLampSignal {
    /// @notice Latest Ethereum timestamp at which the relayed levels were read.
    function observedAt() external view returns (uint64);

    /// @notice Whether the levels were read on Ethereum within the last `maxAge` seconds.
    function isFresh(uint256 maxAge) external view returns (bool);
}

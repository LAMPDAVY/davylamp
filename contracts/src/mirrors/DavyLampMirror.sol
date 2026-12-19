// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyLampMirrorBase} from "./DavyLampMirrorBase.sol";

/// @title DavyLampMirror
/// @notice The Davy Lamp's levels on an Arbitrum-family L2 (Arbitrum One, Robinhood Chain), delivered from
///         Ethereum by the chain's own retryable tickets. No owner, no upgrade path.
/// @dev Only the aliased address of the L1 relay can update it, so the mirror is exactly as trustworthy as the
///      rollup's canonical messaging. State, ordering rules and freshness are in DavyLampMirrorBase.
contract DavyLampMirror is DavyLampMirrorBase {
    /// @dev Arbitrum adds this offset to the address of an L1 contract that sends a message to L2.
    uint160 internal constant ALIAS_OFFSET = uint160(0x1111000000000000000000000000000000001111);

    /// @notice The L1 relay, as it appears on L2 after aliasing.
    address public immutable L1_RELAY_ALIAS;
    /// @notice The L1 relay's own address, for reference.
    address public immutable L1_RELAY;

    constructor(address l1Relay) {
        if (l1Relay == address(0)) revert ZeroAddress();
        L1_RELAY = l1Relay;
        unchecked {
            L1_RELAY_ALIAS = address(uint160(l1Relay) + ALIAS_OFFSET);
        }
    }

    function _checkSender() internal view override {
        if (msg.sender != L1_RELAY_ALIAS) revert NotRelay();
    }
}

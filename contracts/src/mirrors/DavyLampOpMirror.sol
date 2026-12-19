// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {ICrossDomainMessenger} from "../relay/ICrossDomainMessenger.sol";
import {DavyLampMirrorBase} from "./DavyLampMirrorBase.sol";

/// @title DavyLampOpMirror
/// @notice The Davy Lamp's levels on an OP Stack L2 (Base), delivered from Ethereum by the chain's own
///         cross-domain messenger. No owner, no upgrade path.
/// @dev A delivery is accepted only when the caller is the L2 messenger predeploy and the messenger reports
///      the L1 relay as the sender of the message it is relaying, so the mirror is exactly as trustworthy as
///      the rollup's canonical messaging. A message the messenger failed to deliver can be replayed by anyone
///      later; the running maxima in DavyLampMirrorBase make a late or repeated delivery harmless.
contract DavyLampOpMirror is DavyLampMirrorBase {
    /// @notice The L2CrossDomainMessenger predeploy, at the same address on every OP Stack chain.
    address public constant L2_MESSENGER = 0x4200000000000000000000000000000000000007;

    /// @notice The L1 relay, as the messenger reports it in `xDomainMessageSender`.
    address public immutable L1_RELAY;

    constructor(address l1Relay) {
        if (l1Relay == address(0)) revert ZeroAddress();
        L1_RELAY = l1Relay;
    }

    function _checkSender() internal view override {
        if (msg.sender != L2_MESSENGER) revert NotRelay();
        if (ICrossDomainMessenger(L2_MESSENGER).xDomainMessageSender() != L1_RELAY) revert NotRelay();
    }
}

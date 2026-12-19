// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLampSignal} from "../interfaces/IDavyLampSignal.sol";
import {DavyLampMirrorBase} from "../mirrors/DavyLampMirrorBase.sol";
import {ICrossDomainMessenger} from "./ICrossDomainMessenger.sol";

/// @title DavyLampOpRelay
/// @notice Sends the Davy Lamp's current levels from Ethereum to one OP Stack L2 mirror (Base) through the
///         chain's L1CrossDomainMessenger. Anyone can call `relay`; there is no owner and nothing to configure
///         after deployment.
/// @dev The relay reads the lamp itself, so a caller chooses nothing but when. OP Stack deposits carry no
///      separate fee: the L2 gas is bought on L1 inside the deposit, so `relay` takes no ETH. One relay serves
///      one L2; mirror and relay are deployed at precomputed (CREATE3) addresses.
contract DavyLampOpRelay {
    /// @notice L2 gas the mirror's update gets. A first update writes five fields from zero, about 80,000 gas.
    ///         The L2 gas is bought by burning L1 gas, so the limit is kept close: a relay costs about 514,000
    ///         Ethereum gas at this limit (measured against Base's messenger), most of it the messenger's own
    ///         overhead. If a repricing ever starves the update, the L2 messenger keeps the message as failed and
    ///         anyone can replay it with more gas.
    uint32 public constant MIN_GAS_LIMIT = 120_000;

    IDavyLampSignal public immutable LAMP;
    ICrossDomainMessenger public immutable MESSENGER;
    address public immutable MIRROR;

    event Relayed(uint8 threatLevel, uint8 warningLevel, uint64 lastChange);

    error ZeroAddress();

    constructor(IDavyLampSignal lamp, ICrossDomainMessenger messenger, address mirror) {
        if (address(lamp) == address(0) || address(messenger) == address(0) || mirror == address(0)) {
            revert ZeroAddress();
        }
        LAMP = lamp;
        MESSENGER = messenger;
        MIRROR = mirror;
    }

    /// @notice Calldata the mirror receives.
    function payload() public view returns (bytes memory) {
        return abi.encodeCall(
            DavyLampMirrorBase.update,
            // uint64 holds timestamps for billions of years.
            // forge-lint: disable-next-line(unsafe-typecast)
            (LAMP.threatLevel(), LAMP.warningLevel(), LAMP.lastChange(), uint64(block.timestamp))
        );
    }

    /// @notice Push the lamp's levels to the mirror.
    function relay() external {
        MESSENGER.sendMessage(MIRROR, payload(), MIN_GAS_LIMIT);
        // The messenger is the rollup's own contract and the event only restates what was sent.
        // slither-disable-start reentrancy-events
        // forge-lint: disable-next-line(reentrancy-events)
        emit Relayed(LAMP.threatLevel(), LAMP.warningLevel(), LAMP.lastChange());
        // slither-disable-end reentrancy-events
    }
}

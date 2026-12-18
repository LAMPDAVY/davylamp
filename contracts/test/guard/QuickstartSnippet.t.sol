// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyGuard} from "../../src/guard/DavyGuard.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";

/// @dev The contract and test shown on the site's /integrate page, kept here so the page never shows code
///      that does not compile or pass. Change both together.
contract MyVault is DavyGuard {
    // Arbitrum Sepolia copy; on Ethereum pass the lamp and 0.
    constructor() DavyGuard(IDavyLampSignal(0xD80760d0D52D41F6D7e552000b30321c78Cd4816), 14 days) {}

    function withdraw(address to, uint256 amount) external whenThreatBelow(1) {
        // ... your existing logic, unchanged
    }
}

contract QuickstartSnippetTest is Test {
    address constant SIGNAL = 0xD80760d0D52D41F6D7e552000b30321c78Cd4816;
    MyVault vault;
    address user = makeAddr("user");

    function setUp() public {
        vault = new MyVault();
    }

    function test_withdrawStopsWhenTheLampTrips() public {
        vm.etch(SIGNAL, hex"00"); // any code, so calls reach the mocks
        vm.mockCall(SIGNAL, abi.encodeWithSignature("isFresh(uint256)"), abi.encode(true));
        vm.mockCall(SIGNAL, abi.encodeWithSignature("threatLevel()"), abi.encode(uint8(1)));
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 1, 1));
        vault.withdraw(user, 1 ether);
    }

    function test_withdrawPassesWhileTheLampIsQuiet() public {
        vm.etch(SIGNAL, hex"00");
        vm.mockCall(SIGNAL, abi.encodeWithSignature("isFresh(uint256)"), abi.encode(true));
        vm.mockCall(SIGNAL, abi.encodeWithSignature("threatLevel()"), abi.encode(uint8(0)));
        vault.withdraw(user, 1 ether);
    }

    function test_withdrawStopsWhenTheCopyGoesQuiet() public {
        vm.etch(SIGNAL, hex"00");
        vm.mockCall(SIGNAL, abi.encodeWithSignature("isFresh(uint256)"), abi.encode(false));
        vm.mockCall(SIGNAL, abi.encodeWithSignature("threatLevel()"), abi.encode(uint8(0)));
        vm.expectRevert(DavyGuard.DavySignalStale.selector);
        vault.withdraw(user, 1 ether);
    }
}

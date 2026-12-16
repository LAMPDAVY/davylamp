// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyGuard} from "../../src/guard/DavyGuard.sol";
import {GuardedVault} from "../../src/examples/GuardedVault.sol";
import {DavyLampMirror} from "../../src/mirrors/DavyLampMirror.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";
import {KnownKeyLamp, LampFixtures} from "../lamp/LampFixtures.sol";

contract Guarded is DavyGuard {
    uint256 public calls;

    constructor(IDavyLampSignal s, uint256 maxAge) DavyGuard(s, maxAge) {}

    function below(uint8 limit) external whenThreatBelow(limit) {
        ++calls;
    }

    function atLeast(uint8 level) external whenThreatAtLeast(level) {
        ++calls;
    }

    function soft(uint8 limit) external view returns (bool) {
        return _threatBelow(limit);
    }
}

contract DavyGuardTest is Test, LampFixtures {
    uint160 constant OFFSET = uint160(0x1111000000000000000000000000000000001111);
    bytes32 constant SALT = keccak256("salt");
    uint256 constant MAX_AGE = 14 days;

    KnownKeyLamp lamp;
    DavyLampMirror mirror;
    address relay = makeAddr("relay");
    address solver = makeAddr("solver");

    function setUp() public {
        vm.warp(1_800_000_000);
        lamp = new KnownKeyLamp(knownArmed());
        mirror = new DavyLampMirror(relay);
    }

    function _trip(uint8 id) internal {
        vm.prank(solver);
        lamp.commit(lamp.commitmentOf(id, knownK(id), solver, SALT));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(id, knownK(id), SALT);
    }

    function _push(uint8 threat) internal {
        vm.prank(address(uint160(relay) + OFFSET));
        mirror.update(threat, 0, uint64(block.timestamp), uint64(block.timestamp));
    }

    // Lamp on Ethereum, no freshness check.

    function test_lamp_allowsBelowAndBlocksAtLimit() public {
        Guarded g = new Guarded(IDavyLampSignal(address(lamp)), 0);
        g.below(1);
        _trip(0);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 1, 1));
        g.below(1);
        g.below(2);
        assertEq(g.calls(), 2);
    }

    function test_lamp_atLeast() public {
        Guarded g = new Guarded(IDavyLampSignal(address(lamp)), 0);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 0, 1));
        g.atLeast(1);
        _trip(1);
        g.atLeast(1);
        g.atLeast(2);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 2, 3));
        g.atLeast(3);
    }

    // Mirror on an L2, with freshness.

    function test_mirror_neverRelayedIsStale() public {
        Guarded g = new Guarded(IDavyLampSignal(address(mirror)), MAX_AGE);
        vm.expectRevert(DavyGuard.DavySignalStale.selector);
        g.below(1);
        assertFalse(g.soft(1));
    }

    function test_mirror_freshThenStale() public {
        Guarded g = new Guarded(IDavyLampSignal(address(mirror)), MAX_AGE);
        _push(0);
        g.below(1);
        assertTrue(g.soft(1));
        vm.warp(block.timestamp + MAX_AGE);
        g.below(1);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(DavyGuard.DavySignalStale.selector);
        g.below(1);
        assertFalse(g.soft(1));
        _push(0);
        g.below(1);
    }

    function test_mirror_threatBlocks() public {
        Guarded g = new Guarded(IDavyLampSignal(address(mirror)), MAX_AGE);
        _push(2);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 2, 2));
        g.below(2);
        assertFalse(g.soft(2));
        g.below(3);
    }

    function test_mirror_atLeastIgnoresStaleness() public {
        Guarded g = new Guarded(IDavyLampSignal(address(mirror)), MAX_AGE);
        _push(1);
        vm.warp(block.timestamp + 365 days);
        g.atLeast(1);
    }

    function test_signalWithoutCodeFailsClosed() public {
        Guarded g = new Guarded(IDavyLampSignal(makeAddr("nothing")), 0);
        vm.expectRevert();
        g.below(1);
    }

    function test_maxAgeOnLampFailsClosed() public {
        // A lamp has no isFresh: configuring a max age against it is a mistake, and it must not pass silently.
        Guarded g = new Guarded(IDavyLampSignal(address(lamp)), MAX_AGE);
        vm.expectRevert();
        g.below(1);
    }

    function test_zeroSignalRejected() public {
        vm.expectRevert(DavyGuard.DavyZeroSignal.selector);
        new Guarded(IDavyLampSignal(address(0)), 0);
    }

    function testFuzz_belowMatchesLevel(uint8 threat, uint8 limit) public {
        Guarded g = new Guarded(IDavyLampSignal(address(mirror)), MAX_AGE);
        _push(threat);
        assertEq(g.soft(limit), threat < limit);
        if (threat < limit) {
            g.below(limit);
        } else {
            vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, threat, limit));
            g.below(limit);
        }
    }
}

contract GuardedVaultTest is Test, LampFixtures {
    bytes32 constant SALT = keccak256("salt");
    bytes32 constant SECRET = keccak256("recovery secret");

    KnownKeyLamp lamp;
    GuardedVault vault;
    address user = makeAddr("user");
    address safeDest = makeAddr("safeDest");
    address thief = makeAddr("thief");
    address solver = makeAddr("solver");

    function setUp() public {
        lamp = new KnownKeyLamp(knownArmed());
        vault = new GuardedVault(IDavyLampSignal(address(lamp)), 0);
        vm.deal(user, 10 ether);
        vm.prank(user);
        vault.deposit{value: 1 ether}(keccak256(abi.encode(SECRET, safeDest)));
    }

    function _trip(uint8 id) internal {
        vm.prank(solver);
        lamp.commit(lamp.commitmentOf(id, knownK(id), solver, SALT));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(id, knownK(id), SALT);
    }

    function test_firstDepositNeedsRecovery() public {
        vm.deal(thief, 1 ether);
        vm.prank(thief);
        vm.expectRevert(GuardedVault.NoRecovery.selector);
        vault.deposit{value: 1 ether}(bytes32(0));
    }

    function test_withdrawBeforeTrip() public {
        vm.prank(user);
        vault.withdraw(user, 0.4 ether);
        assertEq(vault.balanceOf(user), 0.6 ether);
        assertEq(user.balance, 9.4 ether);
    }

    function test_tripStopsWithdrawAndDeposit() public {
        _trip(0);
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 1, 1));
        vault.withdraw(user, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(DavyGuard.DavyThreat.selector, 1, 1));
        vault.deposit{value: 1 ether}(bytes32(0));
        vm.stopPrank();
    }

    function test_recoveryAfterTripPaysOnlyCommittedDestination() public {
        _trip(3);
        // A front-runner who copied the secret can only send the funds to the owner's chosen address.
        vm.prank(thief);
        vm.expectRevert(GuardedVault.WrongSecret.selector);
        vault.recover(user, SECRET, thief);
        vm.prank(thief);
        vault.recover(user, SECRET, safeDest);
        assertEq(safeDest.balance, 1 ether);
        assertEq(vault.balanceOf(user), 0);
        assertEq(vault.recoveryOf(user), bytes32(0));
    }

    function test_recoverySecretCannotBeReplayed() public {
        vault.recover(user, SECRET, safeDest);
        vm.prank(user);
        vm.expectRevert(GuardedVault.NoRecovery.selector);
        vault.deposit{value: 1 ether}(bytes32(0));
        vm.expectRevert(GuardedVault.NoRecovery.selector);
        vault.recover(user, SECRET, safeDest);
    }
}

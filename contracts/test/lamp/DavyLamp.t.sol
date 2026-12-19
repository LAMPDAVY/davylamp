// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyLamp} from "../../src/DavyLamp.sol";
import {IDavyLamp} from "../../src/interfaces/IDavyLamp.sol";
import {KnownKeyLamp, LampFixtures} from "./LampFixtures.sol";

/// @dev Solver contract that refuses ETH until told otherwise.
contract Refuser {
    bool public accept;

    function setAccept(bool a) external {
        accept = a;
    }

    function commit(DavyLamp lamp, bytes32 h) external {
        lamp.commit(h);
    }

    function reveal(DavyLamp lamp, uint8 id, uint256 k, bytes32 salt) external {
        lamp.reveal(id, k, salt);
    }

    function withdraw(DavyLamp lamp) external {
        lamp.withdraw();
    }

    receive() external payable {
        require(accept, "no");
    }
}

/// @dev Solver contract that tries to re-enter the lamp when paid.
contract Reenterer {
    DavyLamp public lamp;
    uint8 public id;
    uint256 public k;
    bytes32 public salt;
    bool public reentryReverted;

    function arm(DavyLamp l, uint8 i, uint256 key, bytes32 s) external {
        (lamp, id, k, salt) = (l, i, key, s);
        l.commit(l.commitmentOf(i, key, address(this), s));
    }

    function go() external {
        lamp.reveal(id, k, salt);
    }

    receive() external payable {
        try lamp.reveal(id, k, salt) {}
        catch {
            reentryReverted = true;
        }
    }
}

/// @dev Block numbers come from vm.getBlockNumber(): under via-IR, block.number can be cached across vm.roll.
contract DavyLampTest is Test, LampFixtures {
    DavyLamp lamp;
    address solver = makeAddr("solver");
    address funder = makeAddr("funder");
    bytes32 constant SALT = keccak256("salt");

    function setUp() public {
        lamp = new KnownKeyLamp(knownArmed());
        vm.deal(funder, 100 ether);
    }

    function _commit(address who, uint8 id, uint256 k) internal {
        vm.prank(who);
        lamp.commit(lamp.commitmentOf(id, k, who, SALT));
    }

    function _claim(address who, uint8 id) internal {
        _commit(who, id, knownK(id));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(who);
        lamp.reveal(id, knownK(id), SALT);
    }

    // ------------------------------------------------------------ happy path

    function test_initialState() public view {
        assertEq(lamp.rungCount(), 4);
        assertEq(lamp.threatLevel(), 0);
        assertEq(lamp.warningLevel(), 0);
        (bool tripped,) = lamp.rungTripped(0);
        assertFalse(tripped);
    }

    function test_claimEachRungPaysAndRaisesLevel() public {
        for (uint8 id = 0; id < 4; ++id) {
            vm.prank(funder);
            lamp.fund{value: 1 ether}(id);

            uint256 before = solver.balance;
            _commit(solver, id, knownK(id));
            vm.roll(vm.getBlockNumber() + 1);
            vm.expectEmit(true, true, false, true, address(lamp));
            emit IDavyLamp.RungTripped(id, bitsOf(id), IDavyLamp.Tier.Armed, solver, 1 ether);
            vm.prank(solver);
            lamp.reveal(id, knownK(id), SALT);

            assertEq(solver.balance - before, 1 ether, "bounty paid");
            assertEq(lamp.threatLevel(), id + 1, "level raised");
            (bool tripped, uint64 blk) = lamp.rungTripped(id);
            assertTrue(tripped);
            assertEq(blk, vm.getBlockNumber());
            assertEq(lamp.rung(id).solver, solver);
            assertEq(lamp.rung(id).bounty, 0);
        }
        assertEq(address(lamp).balance, 0);
    }

    function test_unfundedRungStillTrips() public {
        _claim(solver, 0);
        assertEq(lamp.threatLevel(), 1);
    }

    function test_levelNeverDecreases() public {
        _claim(solver, 2);
        assertEq(lamp.threatLevel(), 3);
        _claim(solver, 0);
        assertEq(lamp.threatLevel(), 3, "a lower rung does not lower the level");
    }

    function test_lastChangeMovesOnlyWhenLevelRises() public {
        vm.warp(1000);
        _claim(solver, 1);
        assertEq(lamp.lastChange(), 1000);
        vm.warp(2000);
        _claim(solver, 0);
        assertEq(lamp.lastChange(), 1000);
    }

    function test_warningRungMovesOnlyWarningLevel() public {
        DavyLamp.RungConfig[] memory cs = new DavyLamp.RungConfig[](1);
        cs[0] = knownArmed()[0];
        cs[0].tier = IDavyLamp.Tier.Warning;
        cs[0].level = 1;
        lamp = new KnownKeyLamp(cs);
        _claim(solver, 0);
        assertEq(lamp.warningLevel(), 1);
        assertEq(lamp.threatLevel(), 0);
    }

    function test_warningCurvesRaiseOnlyWarningLevel() public {
        lamp = new KnownKeyLamp(knownFull());
        assertEq(lamp.rungCount(), 6);
        _claim(solver, 4);
        assertEq(lamp.warningLevel(), 1);
        assertEq(lamp.threatLevel(), 0);
        _claim(solver, 5);
        assertEq(lamp.warningLevel(), 2);
        assertEq(lamp.threatLevel(), 0);
        _claim(solver, 0);
        assertEq(lamp.threatLevel(), 1);
        assertEq(lamp.warningLevel(), 2);
    }

    function test_revert_warningOrderNotTheGroupOrder() public {
        DavyLamp.RungConfig[] memory cs = knownFull();
        // Inside the Hasse interval, but n * G is not infinity.
        cs[4].curve.n -= 2;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadOrder.selector, 4));
        new KnownKeyLamp(cs);
    }

    function test_revert_warningOrderOutsideHasse() public {
        DavyLamp.RungConfig[] memory cs = knownFull();
        cs[5].curve.n = cs[5].curve.p / 2;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadOrder.selector, 5));
        new KnownKeyLamp(cs);
    }

    function test_revert_warningAnomalous() public {
        DavyLamp.RungConfig[] memory cs = knownFull();
        cs[4].curve.n = cs[4].curve.p;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadOrder.selector, 4));
        new KnownKeyLamp(cs);
    }

    function test_revert_warningOrderOfAnotherCurve() public {
        // p + 1 is inside the Hasse interval (the order of a supersingular curve over the same field), but it
        // is not this curve's order, so n * G is not infinity.
        DavyLamp.RungConfig[] memory cs = knownFull();
        cs[5].curve.n = cs[5].curve.p + 1;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadOrder.selector, 5));
        new KnownKeyLamp(cs);
    }

    function test_armedRungsSkipTheOrderCheck() public {
        // The SEC 2 orders are public and not re-checked on-chain; a wrong armed n only shrinks the keys
        // accepted, which the deploy config and the Rust verifier rule out.
        DavyLamp.RungConfig[] memory cs = knownFull();
        cs[0].curve.n += 2;
        lamp = new KnownKeyLamp(cs);
        assertEq(lamp.rungCount(), 6);
    }

    // ------------------------------------------------------------ commit-reveal

    function test_revert_revealInSameBlock() public {
        _commit(solver, 0, knownK(0));
        vm.prank(solver);
        vm.expectRevert(DavyLamp.CommitmentTooNew.selector);
        lamp.reveal(0, knownK(0), SALT);
    }

    function test_revert_revealWithoutCommit() public {
        vm.prank(solver);
        vm.expectRevert(DavyLamp.NoCommitment.selector);
        lamp.reveal(0, knownK(0), SALT);
    }

    function test_revert_revealAfterExpiry() public {
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + lamp.COMMIT_TTL() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.CommitmentExpired.selector);
        lamp.reveal(0, knownK(0), SALT);
    }

    function test_revealAtExactTtlWorks() public {
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + lamp.COMMIT_TTL());
        vm.prank(solver);
        lamp.reveal(0, knownK(0), SALT);
        assertEq(lamp.threatLevel(), 1);
    }

    function test_frontRunnerCannotUseSolversCommitment() public {
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + 1);
        address thief = makeAddr("thief");
        vm.prank(thief);
        vm.expectRevert(DavyLamp.NoCommitment.selector);
        lamp.reveal(0, knownK(0), SALT);
    }

    function test_commitmentIsBoundToRung() public {
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.NoCommitment.selector);
        lamp.reveal(1, knownK(0), SALT);
    }

    function test_revert_duplicateLiveCommitment() public {
        _commit(solver, 0, knownK(0));
        bytes32 h = lamp.commitmentOf(0, knownK(0), solver, SALT);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.AlreadyCommitted.selector);
        lamp.commit(h);
    }

    function test_expiredCommitmentCanBeRenewed() public {
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + lamp.COMMIT_TTL() + 1);
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(0, knownK(0), SALT);
        assertEq(lamp.threatLevel(), 1);
    }

    function test_revert_wrongKey() public {
        uint256 wrong = knownK(0) + 1;
        _commit(solver, 0, wrong);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.InvalidKey.selector);
        lamp.reveal(0, wrong, SALT);
    }

    function test_revert_zeroKey() public {
        _commit(solver, 3, 0);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.InvalidKey.selector);
        lamp.reveal(3, 0, SALT);
    }

    function test_revert_keyEqualToOrder() public {
        uint256 k = curve(3).n; // out of range; k = 0 mod n
        _commit(solver, 3, k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyLamp.InvalidKey.selector);
        lamp.reveal(3, k, SALT);
    }

    function test_revert_tripTwice() public {
        _claim(solver, 0);
        _commit(solver, 0, knownK(0));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.AlreadyTripped.selector, 0));
        lamp.reveal(0, knownK(0), SALT);
    }

    function test_revert_unknownRung() public {
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.UnknownRung.selector, 9));
        lamp.rungTripped(9);
    }

    // ------------------------------------------------------------ funding and payout

    function test_revert_fundZero() public {
        vm.prank(funder);
        vm.expectRevert(DavyLamp.ZeroValue.selector);
        lamp.fund(0);
    }

    function test_revert_fundTrippedRung() public {
        _claim(solver, 0);
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.AlreadyTripped.selector, 0));
        lamp.fund{value: 1}(0);
    }

    function test_bountiesAreSeparatePerRung() public {
        vm.startPrank(funder);
        lamp.fund{value: 1 ether}(0);
        lamp.fund{value: 2 ether}(1);
        vm.stopPrank();
        _claim(solver, 0);
        assertEq(solver.balance, 1 ether);
        assertEq(lamp.rung(1).bounty, 2 ether);
        assertEq(address(lamp).balance, 2 ether);
    }

    function test_noPlainEthTransfers() public {
        vm.prank(funder);
        (bool ok,) = address(lamp).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_failedPushBecomesOwedAndWithdrawable() public {
        Refuser r = new Refuser();
        vm.prank(funder);
        lamp.fund{value: 1 ether}(0);

        r.commit(lamp, lamp.commitmentOf(0, knownK(0), address(r), SALT));
        vm.roll(vm.getBlockNumber() + 1);
        r.reveal(lamp, 0, knownK(0), SALT);

        assertEq(lamp.threatLevel(), 1, "trip does not depend on payment");
        assertEq(lamp.owed(address(r)), 1 ether);

        vm.expectRevert(DavyLamp.TransferFailed.selector);
        r.withdraw(lamp);

        r.setAccept(true);
        r.withdraw(lamp);
        assertEq(address(r).balance, 1 ether);
        assertEq(lamp.owed(address(r)), 0);

        vm.expectRevert(DavyLamp.NothingOwed.selector);
        r.withdraw(lamp);
    }

    function test_reentryOnPayoutGainsNothing() public {
        Reenterer r = new Reenterer();
        vm.prank(funder);
        lamp.fund{value: 1 ether}(0);
        r.arm(lamp, 0, knownK(0), SALT);
        vm.roll(vm.getBlockNumber() + 1);
        r.go();
        assertTrue(r.reentryReverted());
        assertEq(address(r).balance, 1 ether);
        assertEq(address(lamp).balance, 0);
    }

    // ------------------------------------------------------------ constructor checks

    function test_revert_noRungs() public {
        vm.expectRevert(DavyLamp.NoRungs.selector);
        new KnownKeyLamp(new DavyLamp.RungConfig[](0));
    }

    function test_revert_armedLevelOutOfRange() public {
        DavyLamp.RungConfig[] memory cs = knownArmed();
        cs[0].level = 5;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadLevel.selector, 0));
        new KnownKeyLamp(cs);
        cs[0].level = 0;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadLevel.selector, 0));
        new KnownKeyLamp(cs);
    }

    function test_revert_warningLevelOutOfRange() public {
        DavyLamp.RungConfig[] memory cs = knownArmed();
        cs[1].tier = IDavyLamp.Tier.Warning;
        cs[1].level = 3;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadLevel.selector, 1));
        new KnownKeyLamp(cs);
    }

    function test_revert_targetOffCurve() public {
        DavyLamp.RungConfig[] memory cs = knownArmed();
        cs[2].qy += 1;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadCurve.selector, 2));
        new KnownKeyLamp(cs);
    }

    function test_revert_wrongBits() public {
        DavyLamp.RungConfig[] memory cs = knownArmed();
        cs[0].bits = 161;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.BadBits.selector, 0));
        new KnownKeyLamp(cs);
    }

    function test_revert_ecrecoverOnOtherCurve() public {
        DavyLamp.RungConfig[] memory cs = knownArmed();
        cs[0].useEcrecover = true;
        vm.expectRevert(abi.encodeWithSelector(DavyLamp.EcrecoverNotSecp256k1.selector, 0));
        new KnownKeyLamp(cs);
    }

    // ------------------------------------------------------------ gas

    function test_gas_reveal() public {
        lamp = new KnownKeyLamp(knownFull());
        for (uint8 id = 0; id < 6; ++id) {
            vm.prank(funder);
            lamp.fund{value: 1 ether}(id);
            _commit(solver, id, knownK(id));
            vm.roll(vm.getBlockNumber() + 1);
            vm.prank(solver);
            uint256 g = gasleft();
            lamp.reveal(id, knownK(id), SALT);
            emit log_named_uint(string.concat("reveal gas, rung ", vm.toString(id)), g - gasleft());
        }
    }
}

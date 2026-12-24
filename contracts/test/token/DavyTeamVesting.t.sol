// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyTeamVesting, IERC20Minimal} from "../../src/token/DavyTeamVesting.sol";
import {DeployTeamVesting} from "../../script/DeployTeamVesting.s.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    bool public returnFalse;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setReturnFalse(bool v) external {
        returnFalse = v;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (returnFalse) return false;
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract DavyTeamVestingTest is Test {
    MockToken internal token;
    DavyTeamVesting internal vesting;
    address internal constant BENEFICIARY = address(0xBEEF);
    uint64 internal constant START = 1_000_000;
    uint64 internal constant DURATION = 365 days;
    uint256 internal constant AMOUNT = 5_751_844 ether;

    function setUp() public {
        token = new MockToken();
        vesting = new DavyTeamVesting(address(token), BENEFICIARY, START, DURATION);
        token.mint(address(vesting), AMOUNT);
    }

    function test_constructorRejectsZeroValues() public {
        vm.expectRevert(DavyTeamVesting.ZeroAddress.selector);
        new DavyTeamVesting(address(0), BENEFICIARY, START, DURATION);
        vm.expectRevert(DavyTeamVesting.ZeroAddress.selector);
        new DavyTeamVesting(address(token), address(0), START, DURATION);
        vm.expectRevert(DavyTeamVesting.ZeroDuration.selector);
        new DavyTeamVesting(address(token), BENEFICIARY, START, 0);
    }

    function test_nothingBeforeStart() public {
        vm.warp(START - 1);
        assertEq(vesting.releasable(), 0);
        vm.expectRevert(DavyTeamVesting.NothingToRelease.selector);
        vesting.release();
    }

    function test_linearAfterStart() public {
        vm.warp(START + DURATION / 4);
        assertEq(vesting.releasable(), AMOUNT / 4);
        vesting.release();
        assertEq(token.balanceOf(BENEFICIARY), AMOUNT / 4);
        assertEq(vesting.released(), AMOUNT / 4);
        assertEq(vesting.releasable(), 0);
    }

    function test_everythingAtEnd() public {
        vm.warp(START + DURATION / 2);
        vesting.release();
        vm.warp(vesting.end());
        vesting.release();
        assertEq(token.balanceOf(BENEFICIARY), AMOUNT);
        assertEq(token.balanceOf(address(vesting)), 0);
    }

    function test_anyoneCallsButOnlyBeneficiaryReceives() public {
        vm.warp(START + DURATION / 2);
        vm.prank(address(0xCAFE));
        vesting.release();
        assertEq(token.balanceOf(address(0xCAFE)), 0);
        assertEq(token.balanceOf(BENEFICIARY), AMOUNT / 2);
    }

    function test_lateDepositVestsOnSameSchedule() public {
        vm.warp(START + DURATION / 2);
        vesting.release();
        token.mint(address(vesting), AMOUNT);
        assertEq(vesting.releasable(), AMOUNT / 2);
    }

    function test_revertsWhenTokenReturnsFalse() public {
        vm.warp(START + DURATION / 2);
        token.setReturnFalse(true);
        vm.expectRevert(DavyTeamVesting.TransferFailed.selector);
        vesting.release();
    }

    /// Released never exceeds what the schedule allows, whatever the order of release() calls.
    function testFuzz_neverAheadOfSchedule(uint32[4] memory steps) public {
        uint256 t = START;
        for (uint256 i = 0; i < steps.length; i++) {
            t += uint256(steps[i]) % (DURATION / 2);
            vm.warp(t);
            if (vesting.releasable() > 0) vesting.release();
            uint256 cap = t >= vesting.end() ? AMOUNT : (AMOUNT * (t - START)) / DURATION;
            assertLe(token.balanceOf(BENEFICIARY), cap);
            assertEq(token.balanceOf(BENEFICIARY) + token.balanceOf(address(vesting)), AMOUNT);
        }
    }
}

/// @notice Runs the deploy script against the real $DAVY token on a Robinhood Chain fork.
///         Set ROBINHOOD_RPC_URL to use another endpoint; it defaults to a public one.
contract DavyTeamVestingForkTest is Test {
    address internal constant DAVY = 0xda9CDCe634cA76A8FCeCd475E26A122a6c030d4b;
    address internal constant TEAM = 0x9536B1B2ebeC191738eBe98237EBDD554AAE0879;

    function test_forkDeployLocksTeamBalance() public {
        vm.createSelectFork(vm.envOr("ROBINHOOD_RPC_URL", string("https://robinhood.drpc.org")));
        // The team's launch-block purchase; given here so the test does not depend on the live balance.
        uint256 balance = 5_751_844 ether;
        deal(DAVY, TEAM, balance);

        DavyTeamVesting vesting = new DeployTeamVesting().deploy(TEAM, TEAM, balance);

        assertEq(IERC20Minimal(DAVY).balanceOf(TEAM), 0);
        assertEq(IERC20Minimal(DAVY).balanceOf(address(vesting)), balance);
        assertEq(vesting.START(), 1798038951 + 90 days);
        assertEq(vesting.end(), uint256(1798038951) + 90 days + 365 days);

        vm.warp(vesting.START() - 1);
        assertEq(vesting.releasable(), 0);
        vm.warp(vesting.end());
        vesting.release();
        assertEq(IERC20Minimal(DAVY).balanceOf(TEAM), balance);
    }
}

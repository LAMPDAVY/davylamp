// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyLamp} from "../../src/DavyLamp.sol";
import {KnownKeyLamp, LampFixtures} from "./LampFixtures.sol";

/// @dev Random funders, committers and revealers, some with right keys, some with wrong ones.
contract LampHandler is Test, LampFixtures {
    DavyLamp public lamp;
    address[] public actors;
    uint8 public maxThreatSeen;
    uint8 public maxWarningSeen;
    uint256 public totalFunded;
    uint256 public totalPaid;
    uint256 public trips;
    mapping(uint8 => uint256) public payouts;

    constructor(DavyLamp l) {
        lamp = l;
        for (uint256 i = 0; i < 3; ++i) {
            actors.push(makeAddr(string.concat("actor", vm.toString(i))));
        }
    }

    function fund(uint256 actorSeed, uint8 id, uint96 amount) external {
        id = uint8(bound(id, 0, 3));
        amount = uint96(bound(amount, 1, 10 ether));
        address a = actors[actorSeed % actors.length];
        vm.deal(a, amount);
        vm.prank(a);
        try lamp.fund{value: amount}(id) {
            totalFunded += amount;
        } catch {}
    }

    function claim(uint256 actorSeed, uint8 id, bool rightKey, bytes32 salt) external {
        id = uint8(bound(id, 0, 3));
        address a = actors[actorSeed % actors.length];
        uint256 k = rightKey ? knownK(id) : knownK(id) ^ 1;
        vm.prank(a);
        try lamp.commit(lamp.commitmentOf(id, k, a, salt)) {} catch {}
        vm.roll(vm.getBlockNumber() + 1);
        uint256 before = a.balance;
        vm.prank(a);
        try lamp.reveal(id, k, salt) {
            trips++;
            uint256 paid = a.balance - before;
            payouts[id] += paid;
            totalPaid += paid;
        } catch {}
        _track();
    }

    function _track() internal {
        if (lamp.threatLevel() > maxThreatSeen) maxThreatSeen = lamp.threatLevel();
        if (lamp.warningLevel() > maxWarningSeen) maxWarningSeen = lamp.warningLevel();
    }
}

contract DavyLampInvariantTest is Test, LampFixtures {
    DavyLamp lamp;
    LampHandler handler;

    function setUp() public {
        lamp = new KnownKeyLamp(knownArmed());
        handler = new LampHandler(lamp);
        targetContract(address(handler));
    }

    /// @dev Guards against a vacuous run: the handler must actually trip rungs.
    function afterInvariant() public view {
        assertGt(handler.trips(), 0, "no rung was ever tripped");
    }

    /// @dev The level is never below the highest level observed.
    function invariant_levelNeverDecreases() public view {
        assertEq(lamp.threatLevel(), handler.maxThreatSeen());
        assertEq(lamp.warningLevel(), handler.maxWarningSeen());
    }

    /// @dev The level equals the highest tripped armed rung.
    function invariant_levelMatchesTrippedRungs() public view {
        uint8 expected;
        for (uint8 id = 0; id < 4; ++id) {
            (bool tripped,) = lamp.rungTripped(id);
            if (tripped && id + 1 > expected) expected = id + 1;
        }
        assertEq(lamp.threatLevel(), expected);
    }

    /// @dev Every wei funded is either still in an untripped rung or was paid out; none is stuck or lost.
    function invariant_fundsConserved() public view {
        uint256 held;
        for (uint8 id = 0; id < 4; ++id) {
            DavyLamp.Rung memory r = lamp.rung(id);
            if (r.tripped) assertEq(r.bounty, 0, "tripped rung keeps no bounty");
            held += r.bounty;
        }
        assertEq(address(lamp).balance, held, "balance equals open bounties");
        assertEq(handler.totalFunded(), held + handler.totalPaid(), "funded = held + paid");
    }
}

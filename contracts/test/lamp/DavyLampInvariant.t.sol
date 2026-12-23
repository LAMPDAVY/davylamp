// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyLamp} from "../../src/DavyLamp.sol";
import {KnownKeyLamp, LampFixtures} from "./LampFixtures.sol";

/// @dev A solver whose receive function can be switched off, to exercise the `owed` fallback.
contract SwitchableSolver {
    bool public accepting;

    function setAccepting(bool on) external {
        accepting = on;
    }

    receive() external payable {
        require(accepting, "closed");
    }
}

/// @dev Random funders, committers and revealers, some with right keys, some with wrong ones. One solver is a
///      contract that may refuse ETH, so failed payouts and later withdrawals are exercised too.
contract LampHandler is Test, LampFixtures {
    DavyLamp public lamp;
    address[] public actors;
    uint8 public maxThreatSeen;
    uint8 public maxWarningSeen;
    uint256 public totalFunded;
    uint256 public totalPaid;
    uint256 public trips;
    uint256 public owedPayouts;
    uint256 public withdrawals;
    mapping(uint8 => uint256) public payouts;
    SwitchableSolver public switchable;

    constructor(DavyLamp l) {
        lamp = l;
        for (uint256 i = 0; i < 3; ++i) {
            actors.push(makeAddr(string.concat("actor", vm.toString(i))));
        }
        switchable = new SwitchableSolver();
        actors.push(address(switchable));
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function withdraw(uint256 actorSeed) external {
        address a = actors[actorSeed % actors.length];
        uint256 before = a.balance;
        vm.prank(a);
        try lamp.withdraw() {
            uint256 paid = a.balance - before;
            totalPaid += paid;
            withdrawals++;
        } catch {}
    }

    function fund(uint256 actorSeed, uint8 id, uint96 amount) external {
        id = uint8(bound(id, 0, 5));
        amount = uint96(bound(amount, 1, 10 ether));
        address a = actors[actorSeed % actors.length];
        vm.deal(a, amount);
        vm.prank(a);
        try lamp.fund{value: amount}(id) {
            totalFunded += amount;
        } catch {}
    }

    /// @param accepting Whether the contract solver takes ETH during this claim.
    function claim(uint256 actorSeed, uint8 id, bool rightKey, bytes32 salt, bool accepting) external {
        id = uint8(bound(id, 0, 5));
        switchable.setAccepting(accepting);
        address a = actors[actorSeed % actors.length];
        uint256 k = rightKey ? knownK(id) : knownK(id) ^ 1;
        vm.prank(a);
        try lamp.commit(lamp.commitmentOf(id, k, a, salt)) {} catch {}
        vm.roll(vm.getBlockNumber() + 1);
        uint256 before = a.balance;
        uint256 owedBefore = lamp.owed(a);
        vm.prank(a);
        try lamp.reveal(id, k, salt) {
            trips++;
            if (lamp.owed(a) > owedBefore) owedPayouts++;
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
        // The mainnet layout: armed rungs 0 to 3 (threat 1 to 4), warning rungs 4 and 5 (warning 1 and 2).
        lamp = new KnownKeyLamp(knownFull());
        handler = new LampHandler(lamp);
        targetContract(address(handler));
        // Only the actions; the handler's getters would dilute the calls.
        bytes4[] memory actions = new bytes4[](3);
        actions[0] = LampHandler.fund.selector;
        actions[1] = LampHandler.claim.selector;
        actions[2] = LampHandler.withdraw.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: actions}));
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
        uint8 threat;
        uint8 warning;
        for (uint8 id = 0; id < 6; ++id) {
            (bool tripped,) = lamp.rungTripped(id);
            if (!tripped) continue;
            if (id < 4 && id + 1 > threat) threat = id + 1;
            if (id >= 4 && id - 3 > warning) warning = id - 3;
        }
        assertEq(lamp.threatLevel(), threat, "threat equals the highest tripped armed rung");
        assertEq(lamp.warningLevel(), warning, "warning equals the highest tripped warning rung");
    }

    /// @dev Every wei funded is in an untripped rung, owed to a solver whose payout failed, or paid out; none
    ///      is stuck or lost.
    function invariant_fundsConserved() public view {
        uint256 held;
        for (uint8 id = 0; id < 6; ++id) {
            DavyLamp.Rung memory r = lamp.rung(id);
            if (r.tripped) assertEq(r.bounty, 0, "tripped rung keeps no bounty");
            held += r.bounty;
        }
        uint256 owed;
        for (uint256 i = 0; i < handler.actorCount(); ++i) {
            owed += lamp.owed(handler.actors(i));
        }
        assertEq(address(lamp).balance, held + owed, "balance equals open bounties plus owed");
        assertEq(handler.totalFunded(), held + owed + handler.totalPaid(), "funded = held + owed + paid");
    }
}

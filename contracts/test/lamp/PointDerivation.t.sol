// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyLamp} from "../../src/DavyLamp.sol";
import {DrandQuicknet} from "../../src/lib/DrandQuicknet.sol";
import {PointDerivation} from "../../src/lib/PointDerivation.sol";
import {LampFixtures} from "./LampFixtures.sol";
import {DerivedPoints as D} from "./DerivedPoints.sol";
import {DrandVectors as DV} from "./DrandVectors.sol";

contract DerivationHarness {
    function check(bytes32 s, uint256 p, uint256 b, uint256 counter, uint256 x, uint256 y) external view {
        PointDerivation.check(s, p, b, counter, x, y);
    }
}

/// @dev The production contract, unmodified, with points derived off-chain by script/derive-points.ts.
///      Agreement here is the differential test between the TypeScript and Solidity derivations.
contract PointDerivationTest is Test, LampFixtures {
    DerivationHarness h;

    function setUp() public {
        vm.chainId(D.CHAIN_ID);
        h = new DerivationHarness();
    }

    function test_productionLampAcceptsDerivedPoints() public {
        DavyLamp lamp = new DavyLamp(DV.ROUND_1, DV.SIG_1, derivedArmed());
        assertEq(lamp.rungCount(), 4);
        assertEq(lamp.BEACON(), D.BEACON);
        assertEq(lamp.BEACON_ROUND(), DV.ROUND_1);
        assertEq(D.BEACON, DV.RANDOMNESS_1, "test points derive from round 1000");
    }

    function test_productionLampAcceptsSixRungs() public {
        DavyLamp lamp = new DavyLamp(DV.ROUND_1, DV.SIG_1, derivedFull());
        assertEq(lamp.rungCount(), 6);
    }

    function test_gas_deployment() public {
        uint256 g = gasleft();
        new DavyLamp(DV.ROUND_1, DV.SIG_1, derivedArmed());
        emit log_named_uint("deployment gas, four armed rungs", g - gasleft());
        g = gasleft();
        new DavyLamp(DV.ROUND_1, DV.SIG_1, derivedFull());
        emit log_named_uint("deployment gas, four armed and two warning rungs", g - gasleft());
    }

    function test_revert_unverifiedBeacon() public {
        vm.expectRevert(DrandQuicknet.InvalidSignature.selector);
        new DavyLamp(DV.ROUND_1, DV.SIG_2, derivedArmed());
    }

    function test_revert_otherBeacon() public {
        vm.expectRevert(PointDerivation.XNotDerived.selector);
        // A valid drand round, but not the one the points were derived from.
        new DavyLamp(DV.ROUND_2, DV.SIG_2, derivedArmed());
    }

    function test_revert_otherChain() public {
        vm.chainId(1);
        vm.expectRevert(PointDerivation.XNotDerived.selector);
        new DavyLamp(DV.ROUND_1, DV.SIG_1, derivedArmed());
    }

    function test_revert_knownKeyPointRejected() public {
        vm.expectRevert(PointDerivation.XNotDerived.selector);
        new DavyLamp(DV.ROUND_1, DV.SIG_1, knownArmed());
    }

    function test_revert_rungsSwapped() public {
        DavyLamp.RungConfig[] memory cs = derivedArmed();
        // Rung ids are part of the seed: the same curve at another index derives another point.
        (cs[1].qx, cs[1].qy, cs[1].counter) = (cs[0].qx, cs[0].qy, cs[0].counter);
        cs[1].curve = cs[0].curve;
        cs[1].bits = cs[0].bits;
        vm.expectRevert(PointDerivation.XNotDerived.selector);
        new DavyLamp(DV.ROUND_1, DV.SIG_1, cs);
    }

    function test_revert_oddRoot() public {
        DavyLamp.RungConfig[] memory cs = derivedArmed();
        cs[3].qy = cs[3].curve.p - cs[3].qy;
        vm.expectRevert(PointDerivation.OddY.selector);
        new DavyLamp(DV.ROUND_1, DV.SIG_1, cs);
    }

    function test_revert_counterTooLarge() public {
        DavyLamp.Curve memory c = curve(3);
        bytes32 s = PointDerivation.seed(D.BEACON, D.CHAIN_ID, 3);
        vm.expectRevert(PointDerivation.CounterTooLarge.selector);
        h.check(s, c.p, c.b, 64, 0, 0);
    }

    /// @dev Skipping the first valid candidate must fail. secp256k1 has p = 3 mod 4, so the test can take
    ///      square roots itself to build a later, otherwise valid point.
    function test_revert_skippedValidCandidate() public {
        DavyLamp.Curve memory c = curve(3);
        bytes32 s = PointDerivation.seed(D.BEACON, D.CHAIN_ID, 3);
        uint256 first = D.SECP256K1_COUNTER;
        for (uint256 j = first + 1; j < 64; ++j) {
            uint256 x = PointDerivation.candidate(s, j, c.p);
            uint256 r = PointDerivation.rhs(x, c.b, c.p);
            if (r == 0 || !PointDerivation.isResidue(r, c.p)) continue;
            uint256 y = PointDerivation.modexp(r, (c.p + 1) >> 2, c.p);
            if (y & 1 == 1) y = c.p - y;
            vm.expectRevert(abi.encodeWithSelector(PointDerivation.EarlierCandidateValid.selector, first));
            h.check(s, c.p, c.b, j, x, y);
            return;
        }
        revert("no later candidate found");
    }

    function testFuzz_residueMatchesSquares(uint256 a) public view {
        uint256 p = curve(3).p;
        a = bound(a, 1, p - 1);
        assertTrue(PointDerivation.isResidue(mulmod(a, a, p), p));
    }
}

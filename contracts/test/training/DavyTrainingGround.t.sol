// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyTrainingGround} from "../../src/training/DavyTrainingGround.sol";
import {PointDerivation} from "../../src/lib/PointDerivation.sol";
import {DrandVectors} from "../lamp/DrandVectors.sol";
import {TrainingVectors as TV} from "./TrainingVectors.sol";
import {Vectors as V} from "../bench/Vectors.sol";

/// @dev Test-only ground that accepts any on-curve point of the right order, so rungs can use points whose
///      keys are known. Everything else, including every curve and order check and the claim, is production.
contract KnownKeyTrainingGround is DavyTrainingGround {
    constructor(RungConfig[] memory configs) DavyTrainingGround(DrandVectors.ROUND_1, DrandVectors.SIG_1, configs) {}

    function _checkDerivation(uint8, RungConfig memory) internal pure override {}
}

abstract contract TrainingFixtures {
    function curveOf(uint256 i) internal pure returns (DavyTrainingGround.Curve memory) {
        TV.V memory v = TV.get(i);
        return DavyTrainingGround.Curve({p: v.p, n: v.n, b: v.b, gx: v.gx, gy: v.gy});
    }

    /// @dev Every rung, on points whose keys are known.
    function knownConfigs() internal pure returns (DavyTrainingGround.RungConfig[] memory cs) {
        cs = new DavyTrainingGround.RungConfig[](TV.COUNT);
        for (uint256 i = 0; i < TV.COUNT; ++i) {
            TV.V memory v = TV.get(i);
            cs[i] = DavyTrainingGround.RungConfig({bits: v.bits, curve: curveOf(i), counter: 0, qx: v.qx, qy: v.qy});
        }
    }

    /// @dev The production layout: every rung on the point derived from the test beacon.
    function derivedConfigs() internal pure returns (DavyTrainingGround.RungConfig[] memory cs) {
        cs = new DavyTrainingGround.RungConfig[](TV.COUNT);
        for (uint256 i = 0; i < TV.COUNT; ++i) {
            TV.V memory v = TV.get(i);
            cs[i] = DavyTrainingGround.RungConfig({
                bits: v.bits, curve: curveOf(i), counter: v.counter, qx: v.dqx, qy: v.dqy
            });
        }
    }

    function one(DavyTrainingGround.RungConfig memory c)
        internal
        pure
        returns (DavyTrainingGround.RungConfig[] memory cs)
    {
        cs = new DavyTrainingGround.RungConfig[](1);
        cs[0] = c;
    }
}

/// @dev Block numbers come from vm.getBlockNumber(): under via-IR, block.number can be cached across vm.roll.
contract DavyTrainingGroundTest is Test, TrainingFixtures {
    DavyTrainingGround ground;
    address solver = makeAddr("solver");
    address thief = makeAddr("thief");
    bytes32 constant SALT = keccak256("salt");

    function setUp() public {
        ground = new KnownKeyTrainingGround(knownConfigs());
    }

    function _commit(address who, uint8 id, uint256 k) internal {
        vm.prank(who);
        ground.commit(ground.commitmentOf(id, k, who, SALT));
    }

    function _claim(address who, uint8 id) internal {
        _commit(who, id, TV.get(id).k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(who);
        ground.reveal(id, TV.get(id).k, SALT);
    }

    // ------------------------------------------------------------ deployment

    function test_derivedPointsDeployFromTheBeacon() public {
        DavyTrainingGround real = new DavyTrainingGround(DrandVectors.ROUND_1, DrandVectors.SIG_1, derivedConfigs());
        assertEq(real.rungCount(), TV.COUNT);
        assertEq(real.BEACON(), TV.BEACON);
        assertEq(real.BEACON_ROUND(), DrandVectors.ROUND_1);
        for (uint8 i = 0; i < TV.COUNT; ++i) {
            DavyTrainingGround.Rung memory r = real.rung(i);
            assertEq(r.config.qx, TV.get(i).dqx);
            assertEq(r.config.bits, TV.get(i).bits);
            assertFalse(r.solved);
        }
    }

    function test_derivationIsChecked() public {
        DavyTrainingGround.RungConfig[] memory cs = derivedConfigs();
        // A known-key point in place of the derived one: the deployer cannot pick a target.
        cs[3].qx = TV.get(3).qx;
        cs[3].qy = TV.get(3).qy;
        vm.expectRevert(PointDerivation.XNotDerived.selector);
        new DavyTrainingGround(DrandVectors.ROUND_1, DrandVectors.SIG_1, cs);
    }

    function test_lampPointsAreNotTrainingPoints() public pure {
        // The training domain tag separates the two: the lamp's seed for the same rung id differs.
        bytes32 lampSeed = PointDerivation.seed(TV.BEACON, TV.CHAIN_ID, 0);
        bytes32 trainingSeed =
            keccak256(abi.encode(keccak256("davy.training.point.v1"), TV.CHAIN_ID, uint8(0), TV.BEACON));
        assertTrue(lampSeed != trainingSeed);
        assertEq(PointDerivation.candidate(trainingSeed, TV.get(0).counter, TV.get(0).p), TV.get(0).dqx);
    }

    function test_rejectsEmptyAndOversizedLadders() public {
        vm.expectRevert(DavyTrainingGround.NoRungs.selector);
        new KnownKeyTrainingGround(new DavyTrainingGround.RungConfig[](0));

        DavyTrainingGround.RungConfig[] memory big = new DavyTrainingGround.RungConfig[](17);
        for (uint256 i = 0; i < 17; ++i) {
            big[i] = knownConfigs()[0];
        }
        vm.expectRevert(DavyTrainingGround.TooManyRungs.selector);
        new KnownKeyTrainingGround(big);
    }

    function test_rejectsWrongBits() public {
        DavyTrainingGround.RungConfig memory c = knownConfigs()[2];
        c.bits = 40;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadBits.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsCurvesAboveNinetySixBits() public {
        // A 160-bit curve is the lamp's territory, whatever its parameters.
        DavyTrainingGround.RungConfig memory c = DavyTrainingGround.RungConfig({
            bits: 160,
            curve: DavyTrainingGround.Curve(
                V.SECP160K1_P, V.SECP160K1_N, V.SECP160K1_B, V.SECP160K1_GX, V.SECP160K1_GY
            ),
            counter: 0,
            qx: V.SECP160K1_QX,
            qy: V.SECP160K1_QY
        });
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadBits.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsPointsOffTheCurve() public {
        DavyTrainingGround.RungConfig memory c = knownConfigs()[1];
        c.qy = c.qy ^ 1;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadCurve.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsAShrunkOrder() public {
        // Half the order would make the rung easier and let half of all keys be refused.
        DavyTrainingGround.RungConfig memory c = knownConfigs()[4];
        c.curve.n = c.curve.n / 2;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadOrder.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsAnOrderInsideHasseThatIsNotTheOrder() public {
        DavyTrainingGround.RungConfig memory c = knownConfigs()[4];
        c.curve.n = c.curve.n + 2;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadOrder.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsAnomalousOrder() public {
        DavyTrainingGround.RungConfig memory c = knownConfigs()[4];
        c.curve.n = c.curve.p;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadOrder.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    function test_rejectsAnOrderOutsideHasse() public {
        DavyTrainingGround.RungConfig memory c = knownConfigs()[4];
        c.curve.n = c.curve.p * 2;
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.BadOrder.selector, 0));
        new KnownKeyTrainingGround(one(c));
    }

    // ------------------------------------------------------------ claims

    function test_initialState() public view {
        assertEq(ground.rungCount(), TV.COUNT);
        assertEq(ground.solvedCount(), 0);
        (bool solved,, address who) = ground.rungSolved(0);
        assertFalse(solved);
        assertEq(who, address(0));
    }

    function test_claimEveryRung() public {
        for (uint8 id = 0; id < TV.COUNT; ++id) {
            _commit(solver, id, TV.get(id).k);
            vm.roll(vm.getBlockNumber() + 1);
            vm.expectEmit(true, true, false, true, address(ground));
            emit DavyTrainingGround.RungSolved(id, TV.get(id).bits, solver, uint64(vm.getBlockNumber()));
            vm.prank(solver);
            ground.reveal(id, TV.get(id).k, SALT);

            (bool solved, uint64 blk, address who) = ground.rungSolved(id);
            assertTrue(solved);
            assertEq(blk, vm.getBlockNumber());
            assertEq(who, solver);
            assertEq(ground.solvedCount(), id + 1);
        }
    }

    function test_revealInTheSameBlockFails() public {
        _commit(solver, 0, TV.get(0).k);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.CommitmentTooNew.selector);
        ground.reveal(0, TV.get(0).k, SALT);
    }

    function test_revealWithoutCommitmentFails() public {
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.NoCommitment.selector);
        ground.reveal(0, TV.get(0).k, SALT);
    }

    function test_answerCopiedFromTheMempoolIsUseless() public {
        _commit(solver, 0, TV.get(0).k);
        vm.roll(vm.getBlockNumber() + 1);
        // The thief sees k in the solver's pending reveal; the commitment names the solver, not the thief.
        vm.prank(thief);
        vm.expectRevert(DavyTrainingGround.NoCommitment.selector);
        ground.reveal(0, TV.get(0).k, SALT);
        vm.prank(solver);
        ground.reveal(0, TV.get(0).k, SALT);
        (,, address who) = ground.rungSolved(0);
        assertEq(who, solver);
    }

    function test_copiedCommitmentDoesNotBlockTheSolver() public {
        bytes32 h = ground.commitmentOf(0, TV.get(0).k, solver, SALT);
        vm.prank(thief);
        ground.commit(h);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        ground.reveal(0, TV.get(0).k, SALT);
        (,, address who) = ground.rungSolved(0);
        assertEq(who, solver);
    }

    function test_expiredCommitmentFails() public {
        _commit(solver, 0, TV.get(0).k);
        vm.roll(vm.getBlockNumber() + ground.COMMIT_TTL() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.CommitmentExpired.selector);
        ground.reveal(0, TV.get(0).k, SALT);
    }

    function test_expiredCommitmentCanBeRenewed() public {
        bytes32 h = ground.commitmentOf(0, TV.get(0).k, solver, SALT);
        vm.prank(solver);
        ground.commit(h);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.AlreadyCommitted.selector);
        ground.commit(h);
        vm.roll(vm.getBlockNumber() + ground.COMMIT_TTL() + 1);
        vm.prank(solver);
        ground.commit(h);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        ground.reveal(0, TV.get(0).k, SALT);
    }

    function test_wrongKeyFails() public {
        uint256 k = TV.get(5).k + 1;
        _commit(solver, 5, k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.InvalidKey.selector);
        ground.reveal(5, k, SALT);
    }

    function test_keyPlusOrderIsRefused() public {
        // k and k + n give the same point; only the reduced key is accepted, so each rung has one answer.
        uint256 k = TV.get(0).k + TV.get(0).n;
        _commit(solver, 0, k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.InvalidKey.selector);
        ground.reveal(0, k, SALT);
    }

    function test_zeroKeyFails() public {
        _commit(solver, 0, 0);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.InvalidKey.selector);
        ground.reveal(0, 0, SALT);
    }

    function test_secondClaimFails() public {
        _claim(solver, 0);
        _commit(thief, 0, TV.get(0).k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.AlreadySolved.selector, 0));
        ground.reveal(0, TV.get(0).k, SALT);
        assertEq(ground.solvedCount(), 1);
    }

    function test_unknownRungFails() public {
        vm.expectRevert(abi.encodeWithSelector(DavyTrainingGround.UnknownRung.selector, uint8(TV.COUNT)));
        ground.rungSolved(uint8(TV.COUNT));
    }

    function test_commitmentIsBoundToChainAndContract() public {
        bytes32 here = ground.commitmentOf(0, 1, solver, SALT);
        DavyTrainingGround other = new KnownKeyTrainingGround(knownConfigs());
        assertTrue(here != other.commitmentOf(0, 1, solver, SALT));
        vm.chainId(1);
        assertTrue(here != ground.commitmentOf(0, 1, solver, SALT));
    }

    function test_gasOfTheLargestClaim() public {
        uint8 id = uint8(TV.COUNT - 1);
        _commit(solver, id, TV.get(id).k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        uint256 before = gasleft();
        ground.reveal(id, TV.get(id).k, SALT);
        uint256 used = before - gasleft();
        emit log_named_uint("reveal gas, 96-bit rung", used);
        assertLt(used, 300_000);
    }

    // ------------------------------------------------------------ fuzz

    /// @dev No key other than the rung's own is ever accepted.
    function testFuzz_onlyTheKeyIsAccepted(uint8 rawId, uint256 k) public {
        uint8 id = uint8(bound(rawId, 0, TV.COUNT - 1));
        vm.assume(k != TV.get(id).k);
        _commit(solver, id, k);
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        vm.expectRevert(DavyTrainingGround.InvalidKey.selector);
        ground.reveal(id, k, SALT);
    }
}

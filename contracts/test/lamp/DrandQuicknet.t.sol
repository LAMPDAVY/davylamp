// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DrandQuicknet} from "../../src/lib/DrandQuicknet.sol";
import {DrandVectors as V} from "./DrandVectors.sol";

contract DrandHarness {
    function verify(uint64 round, bytes memory sig) external view returns (bytes32) {
        return DrandQuicknet.verify(round, sig);
    }

    function hashToG1(bytes memory message) external view returns (bytes memory) {
        return DrandQuicknet.hashToG1(message);
    }

    function compress(bytes memory point) external pure returns (bytes memory) {
        return DrandQuicknet.compress(point);
    }

    function roundTime(uint64 round) external pure returns (uint256) {
        return DrandQuicknet.roundTime(round);
    }
}

/// @dev Vectors come from real quicknet rounds, checked with @noble/curves (script/drand-vectors.ts).
contract DrandQuicknetTest is Test {
    DrandHarness h;

    function setUp() public {
        h = new DrandHarness();
    }

    function _vector(uint256 i)
        internal
        pure
        returns (uint64 round, bytes memory sig, bytes memory compressed, bytes memory hm, bytes32 randomness)
    {
        if (i == 0) return (V.ROUND_0, V.SIG_0, V.SIG_COMPRESSED_0, V.HASHED_MESSAGE_0, V.RANDOMNESS_0);
        if (i == 1) return (V.ROUND_1, V.SIG_1, V.SIG_COMPRESSED_1, V.HASHED_MESSAGE_1, V.RANDOMNESS_1);
        return (V.ROUND_2, V.SIG_2, V.SIG_COMPRESSED_2, V.HASHED_MESSAGE_2, V.RANDOMNESS_2);
    }

    function test_constantsMatchVectors() public pure {
        assertEq(keccak256(DrandQuicknet.PUBLIC_KEY), keccak256(V.PUBLIC_KEY_G2));
        assertEq(keccak256(DrandQuicknet.NEG_G2_GENERATOR), keccak256(V.NEG_G2_GENERATOR));
    }

    function test_hashToG1MatchesNoble() public view {
        for (uint256 i = 0; i < 3; ++i) {
            (uint64 round,,, bytes memory hm,) = _vector(i);
            bytes memory got = h.hashToG1(abi.encodePacked(sha256(abi.encodePacked(round))));
            assertEq(keccak256(got), keccak256(hm), "hash to G1");
        }
    }

    function test_compressMatchesDrand() public view {
        for (uint256 i = 0; i < 3; ++i) {
            (, bytes memory sig, bytes memory compressed,,) = _vector(i);
            assertEq(keccak256(h.compress(sig)), keccak256(compressed), "compression");
        }
    }

    function test_verifyRealRounds() public view {
        for (uint256 i = 0; i < 3; ++i) {
            (uint64 round, bytes memory sig,,, bytes32 randomness) = _vector(i);
            assertEq(h.verify(round, sig), randomness, "randomness");
        }
    }

    function test_revert_signatureForAnotherRound() public {
        (uint64 round,,,,) = _vector(1);
        (, bytes memory otherSig,,,) = _vector(2);
        vm.expectRevert(DrandQuicknet.InvalidSignature.selector);
        h.verify(round, otherSig);
    }

    function test_revert_negatedSignature() public {
        (uint64 round, bytes memory sig,,,) = _vector(1);
        // -sig is on the curve and in the subgroup, but fails the pairing.
        bytes memory neg = _negateG1(sig);
        vm.expectRevert(DrandQuicknet.InvalidSignature.selector);
        h.verify(round, neg);
    }

    function test_revert_pointOffCurve() public {
        (uint64 round, bytes memory sig,,,) = _vector(1);
        sig[127] = bytes1(uint8(sig[127]) ^ 1);
        vm.expectRevert(DrandQuicknet.InvalidSignature.selector);
        h.verify(round, sig);
    }

    function test_revert_badLength() public {
        vm.expectRevert(DrandQuicknet.BadSignatureLength.selector);
        h.verify(1, new bytes(96));
    }

    function test_revert_roundZero() public {
        (, bytes memory sig,,,) = _vector(0);
        vm.expectRevert(DrandQuicknet.BadRound.selector);
        h.verify(0, sig);
    }

    function test_revert_nonZeroPadding() public {
        (, bytes memory sig,,,) = _vector(0);
        sig[0] = 0x01;
        vm.expectRevert(DrandQuicknet.BadEncoding.selector);
        h.compress(sig);
    }

    function test_roundTime() public view {
        assertEq(h.roundTime(1), 1692803367);
        assertEq(h.roundTime(34000000), 1692803367 + 33999999 * 3);
    }

    function test_gas_verify() public {
        (uint64 round, bytes memory sig,,,) = _vector(2);
        uint256 g = gasleft();
        h.verify(round, sig);
        emit log_named_uint("drand verify gas", g - gasleft());
    }

    /// @dev Negate y: p - y, on the 64-byte big-endian encoding.
    function _negateG1(bytes memory sig) internal pure returns (bytes memory out) {
        uint256 pHi = 0x000000000000000000000000000000001a0111ea397fe69a4b1ba7b6434bacd7;
        uint256 pLo = 0x64774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab;
        uint256 yHi;
        uint256 yLo;
        assembly {
            yHi := mload(add(sig, 0x60))
            yLo := mload(add(sig, 0x80))
        }
        uint256 lo;
        uint256 hi;
        unchecked {
            lo = pLo - yLo;
            hi = pHi - yHi - (pLo < yLo ? 1 : 0);
        }
        out = bytes.concat(_slice(sig, 0, 64), bytes32(hi), bytes32(lo));
    }

    function _slice(bytes memory b, uint256 start, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i = 0; i < len; ++i) {
            out[i] = b[start + i];
        }
    }
}

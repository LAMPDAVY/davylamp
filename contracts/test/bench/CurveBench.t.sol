// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test, console2} from "forge-std/Test.sol";
import {KoblitzMul} from "../../src/verifiers/KoblitzMul.sol";
import {Secp256k1Ecrecover} from "../../src/verifiers/Secp256k1Ecrecover.sol";
import {Vectors as V} from "./Vectors.sol";

/// @dev External wrappers so gas is measured per call and shows up in `forge test --gas-report`.
contract Harness {
    function koblitz(uint256 p, uint256 gx, uint256 gy, uint256 n, uint256 k, uint256 qx, uint256 qy)
        external
        pure
        returns (bool)
    {
        return KoblitzMul.verify(p, gx, gy, n, k, qx, qy);
    }

    function ecrecoverTrick(uint256 k, uint256 qx, uint256 qy) external pure returns (bool) {
        return Secp256k1Ecrecover.verify(k, qx, qy);
    }
}

contract CurveBenchTest is Test {
    Harness h;

    function setUp() public {
        h = new Harness();
    }

    function _measure(
        string memory name,
        uint256 p,
        uint256 gx,
        uint256 gy,
        uint256 n,
        uint256 k,
        uint256 qx,
        uint256 qy
    ) internal {
        uint256 g = gasleft();
        bool ok = h.koblitz(p, gx, gy, n, k, qx, qy);
        uint256 used = g - gasleft();
        assertTrue(ok, string.concat(name, ": valid vector rejected"));
        assertFalse(h.koblitz(p, gx, gy, n, k, qx, addmod(qy, 1, p)), string.concat(name, ": wrong Q accepted"));
        assertFalse(h.koblitz(p, gx, gy, n, k + 1, qx, qy), string.concat(name, ": wrong k accepted"));
        assertFalse(h.koblitz(p, gx, gy, n, 0, qx, qy), string.concat(name, ": k = 0 accepted"));
        assertFalse(h.koblitz(p, gx, gy, n, n, qx, qy), string.concat(name, ": k = n accepted"));
        console2.log(name, "gas:", used);
    }

    function test_secp160k1() public {
        _measure(
            "secp160k1",
            V.SECP160K1_P,
            V.SECP160K1_GX,
            V.SECP160K1_GY,
            V.SECP160K1_N,
            V.SECP160K1_K,
            V.SECP160K1_QX,
            V.SECP160K1_QY
        );
    }

    function test_secp192k1() public {
        _measure(
            "secp192k1",
            V.SECP192K1_P,
            V.SECP192K1_GX,
            V.SECP192K1_GY,
            V.SECP192K1_N,
            V.SECP192K1_K,
            V.SECP192K1_QX,
            V.SECP192K1_QY
        );
    }

    function test_secp224k1() public {
        _measure(
            "secp224k1",
            V.SECP224K1_P,
            V.SECP224K1_GX,
            V.SECP224K1_GY,
            V.SECP224K1_N,
            V.SECP224K1_K,
            V.SECP224K1_QX,
            V.SECP224K1_QY
        );
    }

    function test_secp256k1_generic() public {
        _measure(
            "secp256k1 generic",
            V.SECP256K1_P,
            V.SECP256K1_GX,
            V.SECP256K1_GY,
            V.SECP256K1_N,
            V.SECP256K1_K,
            V.SECP256K1_QX,
            V.SECP256K1_QY
        );
    }

    function test_secp256k1_ecrecover() public {
        uint256 g = gasleft();
        bool ok = h.ecrecoverTrick(V.SECP256K1_K, V.SECP256K1_QX, V.SECP256K1_QY);
        uint256 used = g - gasleft();
        assertTrue(ok, "ecrecover: valid vector rejected");
        assertFalse(h.ecrecoverTrick(V.SECP256K1_K + 1, V.SECP256K1_QX, V.SECP256K1_QY), "ecrecover: wrong k accepted");
        assertFalse(h.ecrecoverTrick(0, V.SECP256K1_QX, V.SECP256K1_QY), "ecrecover: k = 0 accepted");
        console2.log("secp256k1 ecrecover gas:", used);
    }

    /// @dev Cross-check: the generic multiplier and the ecrecover trick agree on random scalars.
    function testFuzz_secp256k1_generic_matches_ecrecover(uint256 k) public pure {
        k = bound(k, 1, V.SECP256K1_N - 1);
        (uint256 x, uint256 y, uint256 z) = KoblitzMul.mul(V.SECP256K1_P, V.SECP256K1_GX, V.SECP256K1_GY, k);
        uint256 p = V.SECP256K1_P;
        // Convert to affine with Fermat inversion (test only).
        uint256 zi = _modexp(z, p - 2, p);
        uint256 zi2 = mulmod(zi, zi, p);
        uint256 ax = mulmod(x, zi2, p);
        uint256 ay = mulmod(y, mulmod(zi2, zi, p), p);
        assertTrue(Secp256k1Ecrecover.verify(k, ax, ay));
    }

    function _modexp(uint256 b, uint256 e, uint256 m) internal pure returns (uint256 r) {
        r = 1;
        b %= m;
        while (e > 0) {
            if (e & 1 == 1) r = mulmod(r, b, m);
            b = mulmod(b, b, m);
            e >>= 1;
        }
    }
}

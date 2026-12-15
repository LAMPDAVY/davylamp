// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title KoblitzMul
/// @notice Checks k * G == Q on a short Weierstrass curve with a = 0 (y^2 = x^3 + b), such as the SEC 2
///         Koblitz curves secp160k1, secp192k1, secp224k1 and secp256k1. Benchmark baseline: plain
///         left-to-right double-and-add in Jacobian coordinates, with no inversion (Q is compared in
///         projective form). Not audited; not yet constant-gas; for measurement only.
library KoblitzMul {
    /// @return true if k * (gx, gy) equals (qx, qy) modulo p.
    function verify(uint256 p, uint256 gx, uint256 gy, uint256 n, uint256 k, uint256 qx, uint256 qy)
        internal
        pure
        returns (bool)
    {
        if (k == 0 || k >= n) return false;
        (uint256 x, uint256 y, uint256 z) = mul(p, gx, gy, k);
        if (z == 0) return false;
        uint256 zz = mulmod(z, z, p);
        return mulmod(qx, zz, p) == x && mulmod(qy, mulmod(zz, z, p), p) == y;
    }

    /// @notice k * (gx, gy) in Jacobian coordinates. k must be nonzero.
    function mul(uint256 p, uint256 gx, uint256 gy, uint256 k) internal pure returns (uint256 x, uint256 y, uint256 z) {
        // Start at the top set bit so the accumulator never holds the point at infinity before the loop.
        uint256 i = 255;
        while ((k >> i) & 1 == 0) {
            unchecked {
                --i;
            }
        }
        (x, y, z) = (gx, gy, 1);
        while (i > 0) {
            unchecked {
                --i;
            }
            (x, y, z) = dbl(p, x, y, z);
            if ((k >> i) & 1 == 1) (x, y, z) = addAffine(p, x, y, z, gx, gy);
        }
    }

    /// @dev dbl-2009-l for a = 0.
    function dbl(uint256 p, uint256 x, uint256 y, uint256 z) internal pure returns (uint256, uint256, uint256) {
        if (z == 0 || y == 0) return (0, 1, 0);
        uint256 a = mulmod(x, x, p);
        uint256 b = mulmod(y, y, p);
        uint256 c = mulmod(b, b, p);
        uint256 t = addmod(x, b, p);
        // d = 2 * ((x + b)^2 - a - c)
        uint256 d = addmod(mulmod(t, t, p), p - addmod(a, c, p), p);
        d = addmod(d, d, p);
        uint256 e = mulmod(3, a, p);
        uint256 x3 = addmod(mulmod(e, e, p), p - addmod(d, d, p), p);
        uint256 y3 = addmod(mulmod(e, addmod(d, p - x3, p), p), p - mulmod(8, c, p), p);
        uint256 z3 = mulmod(addmod(y, y, p), z, p);
        return (x3, y3, z3);
    }

    /// @dev madd-2007-bl: Jacobian (x1, y1, z1) plus affine (x2, y2).
    function addAffine(uint256 p, uint256 x1, uint256 y1, uint256 z1, uint256 x2, uint256 y2)
        internal
        pure
        returns (uint256, uint256, uint256)
    {
        if (z1 == 0) return (x2, y2, 1);
        uint256 z1z1 = mulmod(z1, z1, p);
        uint256 u2 = mulmod(x2, z1z1, p);
        uint256 s2 = mulmod(y2, mulmod(z1, z1z1, p), p);
        uint256 h = addmod(u2, p - x1, p);
        uint256 r = addmod(s2, p - y1, p);
        if (h == 0) {
            if (r == 0) return dbl(p, x1, y1, z1);
            return (0, 1, 0);
        }
        r = addmod(r, r, p);
        uint256 hh = mulmod(h, h, p);
        uint256 i4 = mulmod(4, hh, p);
        uint256 j = mulmod(h, i4, p);
        uint256 v = mulmod(x1, i4, p);
        uint256 x3 = addmod(mulmod(r, r, p), p - addmod(j, addmod(v, v, p), p), p);
        uint256 y1j = mulmod(y1, j, p);
        uint256 y3 = addmod(mulmod(r, addmod(v, p - x3, p), p), p - addmod(y1j, y1j, p), p);
        uint256 zh = addmod(z1, h, p);
        uint256 z3 = addmod(mulmod(zh, zh, p), p - addmod(z1z1, hh, p), p);
        return (x3, y3, z3);
    }
}

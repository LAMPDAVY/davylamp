// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title PointDerivation
/// @notice Checks that a rung's target point comes from a public seed, so that nobody knows its private key.
/// @dev Try-and-increment on a short Weierstrass curve with a = 0 (y^2 = x^3 + b):
///        seed = keccak256(abi.encode(DOMAIN, chainId, rungId, beacon))
///        x_i  = uint256(keccak256(abi.encode(seed, i))) mod p
///      The point uses the first i whose x_i^3 + b is a non-zero quadratic residue, and the even root y.
///      The contract never computes a square root: the deployer supplies (i, x, y) and this library checks
///      y^2 == x^3 + b, y even, and that every earlier candidate was rejected (Euler's criterion via modexp).
///      Taking x mod p from a 256-bit hash biases x by at most p / 2^256, negligible for p >= 2^160, and the
///      bias does not help anyone learn the discrete log.
library PointDerivation {
    bytes32 internal constant DOMAIN = keccak256("davy.lamp.point.v1");

    /// @dev Bounds deployment gas; the expected counter is about 2, and 64 failures in a row has odds of 2^-64.
    uint256 internal constant MAX_COUNTER = 64;

    error CounterTooLarge();
    error XNotDerived();
    error NotOnCurve();
    error OddY();
    error EarlierCandidateValid(uint256 index);
    error ModexpFailed();

    function seed(bytes32 beacon, uint256 chainId, uint8 rungId) internal pure returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, chainId, rungId, beacon));
    }

    function candidate(bytes32 s, uint256 i, uint256 p) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(s, i))) % p;
    }

    function rhs(uint256 x, uint256 b, uint256 p) internal pure returns (uint256) {
        return addmod(mulmod(mulmod(x, x, p), x, p), b, p);
    }

    /// @notice Reverts unless (x, y) is the point derived from `s` at `counter` on y^2 = x^3 + b over F_p.
    function check(bytes32 s, uint256 p, uint256 b, uint256 counter, uint256 x, uint256 y) internal view {
        if (counter >= MAX_COUNTER) revert CounterTooLarge();
        if (x != candidate(s, counter, p)) revert XNotDerived();
        uint256 r = rhs(x, b, p);
        if (r == 0 || mulmod(y, y, p) != r || y >= p) revert NotOnCurve();
        if (y & 1 != 0) revert OddY();
        for (uint256 j = 0; j < counter; ++j) {
            uint256 rj = rhs(candidate(s, j, p), b, p);
            if (rj != 0 && isResidue(rj, p)) revert EarlierCandidateValid(j);
        }
    }

    /// @dev Euler's criterion for an odd prime p and 0 < a < p: a is a square iff a^((p-1)/2) == 1.
    function isResidue(uint256 a, uint256 p) internal view returns (bool) {
        return modexp(a, (p - 1) >> 1, p) == 1;
    }

    /// @dev EIP-198 modexp precompile at 0x05.
    function modexp(uint256 base, uint256 exponent, uint256 modulus) internal view returns (uint256 result) {
        bytes memory input = abi.encodePacked(uint256(32), uint256(32), uint256(32), base, exponent, modulus);
        // The modexp precompile, not an untrusted contract.
        // forge-lint: disable-next-line(calls-loop)
        (bool ok, bytes memory out) = address(0x05).staticcall(input);
        if (!ok || out.length != 32) revert ModexpFailed();
        result = abi.decode(out, (uint256));
    }
}

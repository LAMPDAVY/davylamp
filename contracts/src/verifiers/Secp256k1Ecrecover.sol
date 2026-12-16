// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title Secp256k1Ecrecover
/// @notice Checks k * G == Q on secp256k1 using the ecrecover precompile.
/// @dev ecrecover(h, v, r, s) returns the address of r^-1 * (s * R - h * G), where R has x-coordinate r.
///      With R = G, h = 0 and s = k * Gx mod n, the result is the address of k * G.
library Secp256k1Ecrecover {
    uint256 internal constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 internal constant GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798;
    // Gy is even, so the recovery id is 0 and v = 27.
    uint8 internal constant V = 27;

    function verify(uint256 k, uint256 qx, uint256 qy) internal pure returns (bool) {
        if (k == 0 || k >= N) return false;
        uint256 s = mulmod(k, GX, N);
        // ecrecover is used as a scalar multiplication here, not to check a signature.
        // forge-lint: disable-next-line(ecrecover)
        address recovered = ecrecover(bytes32(0), V, bytes32(GX), bytes32(s));
        return recovered != address(0) && recovered == address(uint160(uint256(keccak256(abi.encode(qx, qy)))));
    }
}

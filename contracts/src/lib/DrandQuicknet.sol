// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title DrandQuicknet
/// @notice Verifies a drand quicknet beacon on-chain and returns its randomness.
/// @dev quicknet (chain 52db9ba7...e971) uses the scheme bls-unchained-g1-rfc9380:
///        message    = sha256(uint64 round, big-endian)
///        signature  = BLS on G1, hashed to G1 with RFC 9380 and the DST below
///        public key = a fixed point on G2
///        randomness = sha256(48-byte compressed signature)
///      Verification is the pairing check e(sig, -G2) * e(H(m), pk) == 1 through the EIP-2537 precompiles,
///      which also check that both G1 points lie in the prime-order subgroup.
///
///      The caller passes the signature uncompressed (128 bytes, EIP-2537 encoding: x then y, each a 48-byte
///      value left-padded to 64 bytes). This contract compresses it itself to compute the randomness, so a
///      signature and its claimed randomness can never disagree. Decompressing on-chain would need a square
///      root mod p and buys nothing.
library DrandQuicknet {
    /// @notice quicknet's group public key on G2, EIP-2537 encoding (x.c0, x.c1, y.c0, y.c1).
    bytes internal constant PUBLIC_KEY =
        hex"000000000000000000000000000000000d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a0000000000000000000000000000000003cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d106451000000000000000000000000000000000e5db2b6bfbb01c867749cadffca88b36c24f3012ba09fc4d3022c5c37dce0f977d3adb5d183c7477c442b1f045152730000000000000000000000000000000001a714f2edb74119a2f2b0d5a7c75ba902d163700a61bc224ededd8e63aef7be1aaf8e93d7a9718b047ccddb3eb5d68b";

    /// @notice The negated G2 generator, EIP-2537 encoding.
    bytes internal constant NEG_G2_GENERATOR =
        hex"00000000000000000000000000000000024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80000000000000000000000000000000013e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e000000000000000000000000000000000d1b3cc2c7027888be51d9ef691d77bcb679afda66c73f17f9ee3837a55024f78c71363275a75d75d86bab79f74782aa0000000000000000000000000000000013fa4d4a0ad8b1ce186ed5061789213d993923066dddaf1040bc3ff59f825c78df74f2d75467e25e0f55f8a00fa030ed";

    /// @notice RFC 9380 domain separation tag used by drand for G1 signatures (43 bytes).
    bytes internal constant DST = "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

    uint256 internal constant GENESIS_TIME = 1692803367;
    uint256 internal constant PERIOD = 3;

    /// @dev BLS12-381 base field modulus p, as 48 big-endian bytes.
    bytes internal constant P =
        hex"1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab";
    /// @dev (p - 1) / 2 split as (high word, low word) of the 64-byte encoding, for the y sign test.
    uint256 internal constant HALF_P_HI = 0x000000000000000000000000000000000d0088f51cbff34d258dd3db21a5d66b;
    uint256 internal constant HALF_P_LO = 0xb23ba5c279c2895fb39869507b587b120f55ffff58a9ffffdcff7fffffffd555;

    /// @dev Gas caps per precompile call. A failing EIP-2537 call burns all gas it is given, so a bad
    ///      signature would otherwise cost the whole transaction's gas. Each cap is several times the
    ///      EIP-2537 price (pairing with 2 pairs: 102,900; map: 5,500; add: 375).
    uint256 internal constant PAIRING_GAS = 300_000;
    uint256 internal constant OTHER_GAS = 50_000;

    address internal constant G1_ADD = address(0x0b);
    address internal constant PAIRING_CHECK = address(0x0f);
    address internal constant MAP_FP_TO_G1 = address(0x10);
    address internal constant SHA256 = address(0x02);
    address internal constant MODEXP = address(0x05);

    error BadRound();
    error BadSignatureLength();
    error BadEncoding();
    error ExpandTooLong();
    error InvalidSignature();
    error PrecompileFailed(address precompile);

    /// @notice Reverts unless `signature` is quicknet's signature for `round`; returns that round's randomness.
    function verify(uint64 round, bytes memory signature) internal view returns (bytes32 randomness) {
        if (round == 0) revert BadRound();
        if (signature.length != 128) revert BadSignatureLength();
        bytes memory hm = hashToG1(abi.encodePacked(sha256(abi.encodePacked(round))));
        bytes memory input = bytes.concat(signature, NEG_G2_GENERATOR, hm, PUBLIC_KEY);
        // A precompile at a fixed address: its output size is fixed by EIP-2537.
        // forge-lint: disable-next-line(return-bomb)
        (bool ok, bytes memory out) = PAIRING_CHECK.staticcall{gas: PAIRING_GAS}(input);
        // The precompile fails on points off the curve or outside the subgroup, and returns 0 on a bad pairing.
        if (!ok || out.length != 32 || abi.decode(out, (uint256)) != 1) revert InvalidSignature();
        randomness = sha256(compress(signature));
    }

    /// @notice Unix time at which drand publishes `round`.
    function roundTime(uint64 round) internal pure returns (uint256) {
        if (round == 0) revert BadRound();
        return GENESIS_TIME + (uint256(round) - 1) * PERIOD;
    }

    /// @notice ZCash-style 48-byte compression of a G1 point given in EIP-2537 encoding.
    /// @dev Byte 0 carries the flags: 0x80 compressed, 0x20 when y is the larger of y and p - y.
    function compress(bytes memory point) internal pure returns (bytes memory out) {
        if (point.length != 128) revert BadSignatureLength();
        uint256 xHi;
        uint256 xLo;
        uint256 yHi;
        uint256 yLo;
        assembly ("memory-safe") {
            xHi := mload(add(point, 0x20))
            xLo := mload(add(point, 0x40))
            yHi := mload(add(point, 0x60))
            yLo := mload(add(point, 0x80))
        }
        // Each coordinate is a 48-byte value in 64 bytes: the top 16 bytes must be zero.
        if (xHi >> 128 != 0 || yHi >> 128 != 0) revert BadEncoding();
        bool yLarger = yHi > HALF_P_HI || (yHi == HALF_P_HI && yLo > HALF_P_LO);
        // x < p < 2^381, so the top three bits of its 48 bytes are free for the flags.
        uint256 flags = yLarger ? 0xa0 : 0x80;
        // xHi < 2^128 (checked above) and flags < 2^8, so neither cast truncates.
        // forge-lint: disable-next-line(unsafe-typecast)
        out = abi.encodePacked(uint128(xHi), xLo);
        // forge-lint: disable-next-line(unsafe-typecast)
        out[0] = bytes1(uint8(out[0]) | uint8(flags));
    }

    /// @notice RFC 9380 hash_to_curve for G1 (BLS12381G1_XMD:SHA-256_SSWU_RO_) with drand's DST.
    /// @dev The EIP-2537 map precompile applies the SSWU map, the isogeny and cofactor clearing. Clearing is
    ///      linear, so clear(Q0) + clear(Q1) equals RFC 9380's clear(Q0 + Q1).
    function hashToG1(bytes memory message) internal view returns (bytes memory) {
        bytes memory uniform = expandMessageXmd(message, 128);
        bytes memory q0 = _call(MAP_FP_TO_G1, _fpFromBytes(uniform, 0), 128);
        bytes memory q1 = _call(MAP_FP_TO_G1, _fpFromBytes(uniform, 64), 128);
        return _call(G1_ADD, bytes.concat(q0, q1), 128);
    }

    /// @notice RFC 9380 expand_message_xmd with SHA-256, for `lenInBytes` up to 255 * 32.
    function expandMessageXmd(bytes memory message, uint256 lenInBytes) internal pure returns (bytes memory out) {
        uint256 ell = (lenInBytes + 31) / 32;
        if (ell > 255) revert ExpandTooLong();
        // DST is 43 bytes and lenInBytes is at most 255 * 32, so these casts do not truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes memory dstPrime = bytes.concat(DST, bytes1(uint8(DST.length)));
        // forge-lint: disable-next-line(unsafe-typecast)
        bytes32 b0 = sha256(bytes.concat(new bytes(64), message, bytes2(uint16(lenInBytes)), bytes1(0), dstPrime));
        bytes32 bi = sha256(bytes.concat(b0, bytes1(0x01), dstPrime));
        // Rounding lenInBytes up to whole 32-byte blocks is intended.
        // forge-lint: disable-next-line(divide-before-multiply)
        out = new bytes(ell * 32);
        assembly ("memory-safe") {
            mstore(add(out, 0x20), bi)
        }
        for (uint256 i = 2; i <= ell; ++i) {
            // i <= ell <= 255.
            // forge-lint: disable-next-line(unsafe-typecast)
            bi = sha256(bytes.concat(b0 ^ bi, bytes1(uint8(i)), dstPrime));
            assembly ("memory-safe") {
                mstore(add(out, mul(i, 0x20)), bi)
            }
        }
        assembly ("memory-safe") {
            mstore(out, lenInBytes)
        }
    }

    /// @dev 64 uniform bytes reduced mod p (modexp with exponent 1), returned as a 64-byte Fp element.
    function _fpFromBytes(bytes memory uniform, uint256 offset) private view returns (bytes memory) {
        bytes memory chunk = new bytes(64);
        for (uint256 i = 0; i < 64; ++i) {
            chunk[i] = uniform[offset + i];
        }
        bytes memory reduced = _call(
            MODEXP, bytes.concat(bytes32(uint256(64)), bytes32(uint256(1)), bytes32(uint256(48)), chunk, hex"01", P), 48
        );
        return bytes.concat(bytes16(0), reduced);
    }

    function _call(address precompile, bytes memory input, uint256 outLength) private view returns (bytes memory out) {
        bool ok;
        // Only the fixed EIP-2537 precompiles are called here.
        // forge-lint: disable-next-line(return-bomb)
        (ok, out) = precompile.staticcall{gas: OTHER_GAS}(input);
        if (!ok || out.length != outLength) revert PrecompileFailed(precompile);
    }
}

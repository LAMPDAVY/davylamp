// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IDavyLamp} from "./interfaces/IDavyLamp.sol";
import {DrandQuicknet} from "./lib/DrandQuicknet.sol";
import {PointDerivation} from "./lib/PointDerivation.sol";
import {KoblitzMul} from "./verifiers/KoblitzMul.sol";
import {Secp256k1Ecrecover} from "./verifiers/Secp256k1Ecrecover.sol";

/// @title DavyLamp
/// @notice A tiered quantum canary. Each rung is a public point on an elliptic curve whose private key nobody
///         knows. Whoever reveals a valid private key trips the rung, raises the level and takes the bounty.
/// @dev Design rules (spec 02, requirements K1 to K7 and N1 to N2):
///      - No owner, no upgrade path, no pause. Everything is fixed in the constructor.
///      - Levels only go up. A tripped rung stays tripped and pays once.
///      - Funds leave only to a successful solver.
///      - Sender-bound commit-reveal: the commitment hashes the solver's address, so a revealed key cannot be
///        copied from the mempool.
contract DavyLamp is IDavyLamp {
    struct Curve {
        uint256 p;
        uint256 n;
        uint256 b;
        uint256 gx;
        uint256 gy;
    }

    struct RungConfig {
        uint16 bits;
        Tier tier;
        uint8 level;
        /// @dev Verify through ecrecover; only valid for secp256k1.
        bool useEcrecover;
        Curve curve;
        /// @dev Try-and-increment index of the target point.
        uint256 counter;
        uint256 qx;
        uint256 qy;
    }

    struct Rung {
        RungConfig config;
        uint256 bounty;
        bool tripped;
        uint64 trippedBlock;
        address solver;
    }

    /// @notice Blocks a commitment must wait before its reveal.
    uint64 public constant MIN_COMMIT_AGE = 1;
    /// @notice Blocks after which a commitment expires (about 7 days at 12 s blocks).
    uint64 public constant COMMIT_TTL = 50_400;
    uint8 public constant MAX_ARMED_LEVEL = 4;
    uint8 public constant MAX_WARNING_LEVEL = 2;
    uint256 public constant MAX_RUNGS = 16;

    uint256 internal constant SECP256K1_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F;
    uint256 internal constant SECP256K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 internal constant SECP256K1_GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798;
    uint256 internal constant SECP256K1_GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8;

    /// @notice drand quicknet randomness the target points derive from, and the round it came from.
    bytes32 public immutable BEACON;
    uint64 public immutable BEACON_ROUND;

    uint8 public threatLevel;
    uint8 public warningLevel;
    uint64 public lastChange;

    Rung[] internal _rungs;
    /// @notice Block of each live commitment.
    mapping(bytes32 commitment => uint64 blockNumber) public commitments;
    /// @notice Bounties whose push payment failed, claimable with `withdraw`.
    mapping(address solver => uint256 amount) public owed;

    error NoRungs();
    error TooManyRungs();
    error BadLevel(uint8 rungId);
    error BadCurve(uint8 rungId);
    error BadBits(uint8 rungId);
    error EcrecoverNotSecp256k1(uint8 rungId);
    error BadOrder(uint8 rungId);
    error UnknownRung(uint8 rungId);
    error AlreadyTripped(uint8 rungId);
    error ZeroValue();
    error AlreadyCommitted();
    error NoCommitment();
    error CommitmentTooNew();
    error CommitmentExpired();
    error InvalidKey();
    error NothingOwed();
    error TransferFailed();

    /// @param beaconRound drand quicknet round announced before deployment.
    /// @param beaconSignature That round's signature, uncompressed (EIP-2537 G1 encoding, 128 bytes). The
    ///        constructor verifies it against quicknet's public key, so the deployer cannot choose the beacon.
    constructor(uint64 beaconRound, bytes memory beaconSignature, RungConfig[] memory configs) {
        if (configs.length == 0) revert NoRungs();
        if (configs.length > MAX_RUNGS) revert TooManyRungs();
        BEACON = DrandQuicknet.verify(beaconRound, beaconSignature);
        BEACON_ROUND = beaconRound;
        for (uint256 i = 0; i < configs.length; ++i) {
            // casting to 'uint8' is safe because configs.length <= MAX_RUNGS (16)
            // forge-lint: disable-next-line(unsafe-typecast)
            uint8 id = uint8(i);
            RungConfig memory c = configs[i];
            _checkConfig(id, c);
            _checkDerivation(id, c);
            Rung storage r = _rungs.push();
            r.config = c;
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        lastChange = uint64(block.timestamp);
    }

    // ---------------------------------------------------------------- funding

    /// @notice Add to a rung's bounty. Funds are non-refundable: they leave only to the rung's solver.
    function fund(uint8 rungId) external payable {
        if (msg.value == 0) revert ZeroValue();
        Rung storage r = _rung(rungId);
        if (r.tripped) revert AlreadyTripped(rungId);
        r.bounty += msg.value;
        emit Funded(rungId, msg.sender, msg.value);
    }

    // ---------------------------------------------------------------- claim

    /// @notice Commitment a solver must submit before revealing `k` for `rungId`.
    function commitmentOf(uint8 rungId, uint256 k, address solver, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), rungId, k, solver, salt));
    }

    /// @notice Step 1: commit to a key without revealing it. Compute the hash off-chain with `commitmentOf`.
    function commit(bytes32 commitment) external {
        uint64 existing = commitments[commitment];
        if (existing != 0 && block.number <= existing + COMMIT_TTL) revert AlreadyCommitted();
        // uint64 holds block numbers and timestamps for billions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        commitments[commitment] = uint64(block.number);
        // forge-lint: disable-next-line(unsafe-typecast)
        emit Committed(commitment, uint64(block.number));
    }

    /// @notice Step 2, at least one block later: reveal the key. Trips the rung, raises the level and pays the
    ///         bounty to the caller in the same transaction.
    function reveal(uint8 rungId, uint256 k, bytes32 salt) external {
        Rung storage r = _rung(rungId);
        if (r.tripped) revert AlreadyTripped(rungId);

        bytes32 h = commitmentOf(rungId, k, msg.sender, salt);
        uint64 committedAt = commitments[h];
        if (committedAt == 0) revert NoCommitment();
        if (block.number < committedAt + MIN_COMMIT_AGE) revert CommitmentTooNew();
        if (block.number > committedAt + COMMIT_TTL) revert CommitmentExpired();

        RungConfig storage c = r.config;
        bool valid = c.useEcrecover
            ? Secp256k1Ecrecover.verify(k, c.qx, c.qy)
            : KoblitzMul.verify(c.curve.p, c.curve.gx, c.curve.gy, c.curve.n, k, c.qx, c.qy);
        if (!valid) revert InvalidKey();

        // Effects.
        delete commitments[h];
        uint256 bounty = r.bounty;
        r.bounty = 0;
        r.tripped = true;
        // uint64 holds block numbers for billions of years.
        // forge-lint: disable-next-line(unsafe-typecast)
        r.trippedBlock = uint64(block.number);
        r.solver = msg.sender;
        _raise(c.tier, c.level);
        emit RungTripped(rungId, c.bits, c.tier, msg.sender, bounty);

        // Interaction. All state is final, so re-entry gains nothing. A solver that cannot receive ETH keeps
        // its claim in `owed` instead of blocking the trip.
        if (bounty != 0) {
            // A re-entrant call finds the rung tripped and the commitment deleted (test_reentryOnPayoutGainsNothing).
            // wake-disable-next-line reentrancy
            (bool ok,) = payable(msg.sender).call{value: bounty}("");
            // Writing `owed` after the call is the fallback itself; a re-entrant call finds the rung tripped.
            // slither-disable-next-line reentrancy-benign
            if (!ok) owed[msg.sender] += bounty;
        }
    }

    /// @notice Collect a bounty whose push payment failed.
    function withdraw() external {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ---------------------------------------------------------------- reads

    function rungCount() external view returns (uint256) {
        return _rungs.length;
    }

    function rungTripped(uint8 rungId) external view returns (bool tripped, uint64 blockNumber) {
        Rung storage r = _rung(rungId);
        return (r.tripped, r.trippedBlock);
    }

    function rung(uint8 rungId) external view returns (Rung memory) {
        return _rung(rungId);
    }

    // ---------------------------------------------------------------- internals

    function _raise(Tier tier, uint8 level) internal {
        if (tier == Tier.Armed) {
            uint8 from = threatLevel;
            if (level > from) {
                threatLevel = level;
                // forge-lint: disable-next-line(unsafe-typecast)
                lastChange = uint64(block.timestamp);
                emit LevelRaised(Tier.Armed, from, level);
            }
        } else {
            uint8 from = warningLevel;
            if (level > from) {
                warningLevel = level;
                // forge-lint: disable-next-line(unsafe-typecast)
                lastChange = uint64(block.timestamp);
                emit LevelRaised(Tier.Warning, from, level);
            }
        }
    }

    function _rung(uint8 rungId) internal view returns (Rung storage) {
        if (rungId >= _rungs.length) revert UnknownRung(rungId);
        return _rungs[rungId];
    }

    function _checkConfig(uint8 id, RungConfig memory c) internal pure {
        uint8 maxLevel = c.tier == Tier.Armed ? MAX_ARMED_LEVEL : MAX_WARNING_LEVEL;
        if (c.level == 0 || c.level > maxLevel) revert BadLevel(id);

        Curve memory cv = c.curve;
        if (cv.p < 5 || cv.p & 1 == 0 || cv.n < 2 || cv.b == 0 || cv.b >= cv.p) revert BadCurve(id);
        if (!_onCurve(cv, cv.gx, cv.gy) || !_onCurve(cv, c.qx, c.qy)) revert BadCurve(id);
        if (c.bits != _bitLength(cv.p)) revert BadBits(id);

        if (c.useEcrecover) {
            bool isSecp256k1 = cv.p == SECP256K1_P && cv.n == SECP256K1_N && cv.b == 7 && cv.gx == SECP256K1_GX
                && cv.gy == SECP256K1_GY;
            if (!isSecp256k1) revert EcrecoverNotSecp256k1(id);
        }

        // Warning rungs use curves of our own (fixed by a public rule, see script/gen-training-curves.ts), so the
        // order is checked here: a wrong n could make a rung unsolvable, or easy enough to raise a false
        // warning. n must lie in the Hasse interval and differ from p (not anomalous), and n * G and n * Q must
        // be the point at infinity. Primality of n and the embedding degree are checked off-chain by the
        // generator and the Rust verifier. Armed rungs use the SEC 2 curves, whose orders are public; checking
        // them here too would cost about 2.4 million gas at deployment and put a testnet deployment over the
        // EIP-7825 transaction gas cap.
        if (c.tier == Tier.Warning) {
            uint256 w = 2 * _isqrt(cv.p) + 2;
            if (cv.n == cv.p || cv.n + w < cv.p + 1 || cv.n > cv.p + 1 + w) revert BadOrder(id);
            if (!_killedByN(cv, cv.gx, cv.gy) || !_killedByN(cv, c.qx, c.qy)) revert BadOrder(id);
        }
    }

    /// @dev Virtual only so tests can install points with known keys; the deployed contract never overrides it.
    function _checkDerivation(uint8 id, RungConfig memory c) internal view virtual {
        PointDerivation.check(
            PointDerivation.seed(BEACON, block.chainid, id), c.curve.p, c.curve.b, c.counter, c.qx, c.qy
        );
    }

    function _onCurve(Curve memory cv, uint256 x, uint256 y) private pure returns (bool) {
        return x < cv.p && y < cv.p && mulmod(y, y, cv.p) == PointDerivation.rhs(x, cv.b, cv.p);
    }

    function _killedByN(Curve memory cv, uint256 x, uint256 y) private pure returns (bool) {
        (uint256 rx, uint256 ry, uint256 rz) = KoblitzMul.mul(cv.p, x, y, cv.n);
        return rx == 0 && ry == 1 && rz == 0;
    }

    function _isqrt(uint256 v) private pure returns (uint256 x) {
        if (v < 2) return v;
        x = v;
        uint256 y = (x + 1) >> 1;
        while (y < x) {
            x = y;
            y = (x + v / x) >> 1;
        }
    }

    // `len` is a named return that starts at zero, so v = 0 returns 0.
    // wake-disable-next-line missing-return
    function _bitLength(uint256 v) private pure returns (uint16 len) {
        while (v != 0) {
            ++len;
            v >>= 1;
        }
    }
}

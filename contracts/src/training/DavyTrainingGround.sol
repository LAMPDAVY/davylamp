// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DrandQuicknet} from "../lib/DrandQuicknet.sol";
import {PointDerivation} from "../lib/PointDerivation.sol";
import {KoblitzMul} from "../verifiers/KoblitzMul.sol";

/// @title DavyTrainingGround
/// @notice The solvable rungs of the Davy ladder. Each rung is a public point on a small elliptic curve whose
///         discrete log is within reach of a laptop (about 2^(bits/2) work with Pollard rho). Solving one is a
///         public exercise: it proves a tool works and puts the solver on a leaderboard. It carries no bounty
///         and, by design, cannot touch the lamp's threat or warning level.
/// @dev A separate contract from DavyLamp on purpose (sprint 04 decision): the lamp stays exactly as audited,
///      with only Warning and Armed tiers, so a training claim can never raise a level. The target points are
///      derived from the same drand beacon under a training-only domain tag and checked on-chain, so nobody,
///      us included, knows a rung's key in advance; the claim is the same sender-bound commit-reveal as the
///      lamp, so an answer cannot be copied from the mempool.
contract DavyTrainingGround {
    struct Curve {
        uint256 p;
        uint256 n;
        uint256 b;
        uint256 gx;
        uint256 gy;
    }

    struct RungConfig {
        uint16 bits;
        Curve curve;
        /// @dev Try-and-increment index of the target point.
        uint256 counter;
        uint256 qx;
        uint256 qy;
    }

    /// @notice A rung as `rung()` returns it.
    struct Rung {
        RungConfig config;
        bool solved;
        uint64 solvedBlock;
        address solver;
    }

    /// @dev Storage form of a rung: four slots written at deployment instead of ten. Every value fits because
    ///      p < 2^96 (MAX_BITS), x, y and b are below p, n is at most p + 1 + 2 sqrt(p) + 2 < 2^97, and the
    ///      counter is below PointDerivation.MAX_COUNTER. Creating storage is the dominant deployment cost on
    ///      Sepolia, whose pricing would otherwise push eleven rungs past the 16,777,216 gas transaction cap.
    struct Packed {
        uint128 p;
        uint128 n;
        uint128 gx;
        uint128 gy;
        uint128 qx;
        uint128 qy;
        uint96 b;
        uint16 bits;
        uint8 counter;
        bool solved;
        uint64 solvedBlock;
        address solver;
    }

    /// @notice Blocks a commitment must wait before its reveal.
    uint64 public constant MIN_COMMIT_AGE = 1;
    /// @notice Blocks after which a commitment expires (about 7 days at 12 s blocks).
    uint64 public constant COMMIT_TTL = 50_400;
    uint256 public constant MAX_RUNGS = 16;
    /// @notice Largest training curve, in bits of p. Keeps every training rung below the lamp's Warning tier
    ///         (112 to 128 bits), so a training claim can never be mistaken for a signal.
    uint16 public constant MAX_BITS = 96;

    /// @dev Keeps training points distinct from the lamp's points even at the same rung id and chain.
    bytes32 internal constant TRAINING_DOMAIN = keccak256("davy.training.point.v1");

    /// @notice drand quicknet randomness the target points derive from, and the round it came from.
    bytes32 public immutable BEACON;
    uint64 public immutable BEACON_ROUND;

    /// @notice How many rungs have been solved, for the leaderboard header.
    uint64 public solvedCount;

    Packed[] internal _rungs;
    /// @notice Block of each live commitment.
    mapping(bytes32 commitment => uint64 blockNumber) public commitments;

    error NoRungs();
    error TooManyRungs();
    error BadCurve(uint8 rungId);
    error BadBits(uint8 rungId);
    error BadOrder(uint8 rungId);
    error UnknownRung(uint8 rungId);
    error AlreadySolved(uint8 rungId);
    error AlreadyCommitted();
    error NoCommitment();
    error CommitmentTooNew();
    error CommitmentExpired();
    error InvalidKey();

    event Committed(bytes32 indexed commitment, uint64 blockNumber);
    event RungSolved(uint8 indexed rungId, uint16 bits, address indexed solver, uint64 solvedBlock);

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
            // Casts are safe: _checkConfig bounds every value (see Packed).
            // forge-lint: disable-start(unsafe-typecast)
            _rungs.push(
                Packed({
                    p: uint128(c.curve.p),
                    n: uint128(c.curve.n),
                    gx: uint128(c.curve.gx),
                    gy: uint128(c.curve.gy),
                    qx: uint128(c.qx),
                    qy: uint128(c.qy),
                    b: uint96(c.curve.b),
                    bits: c.bits,
                    counter: uint8(c.counter),
                    solved: false,
                    solvedBlock: 0,
                    solver: address(0)
                })
            );
            // forge-lint: disable-end(unsafe-typecast)
        }
    }

    // ---------------------------------------------------------------- claim

    /// @notice Commitment a solver submits before revealing `k` for `rungId`. Compute it off-chain.
    function commitmentOf(uint8 rungId, uint256 k, address solver, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), rungId, k, solver, salt));
    }

    /// @notice Step 1: commit to a key without revealing it.
    function commit(bytes32 commitment) external {
        uint64 existing = commitments[commitment];
        if (existing != 0 && block.number <= existing + COMMIT_TTL) revert AlreadyCommitted();
        // forge-lint: disable-next-line(unsafe-typecast)
        commitments[commitment] = uint64(block.number);
        // forge-lint: disable-next-line(unsafe-typecast)
        emit Committed(commitment, uint64(block.number));
    }

    /// @notice Step 2, at least one block later: reveal the key. Marks the rung solved and records the solver.
    function reveal(uint8 rungId, uint256 k, bytes32 salt) external {
        Packed storage r = _rung(rungId);
        if (r.solved) revert AlreadySolved(rungId);

        bytes32 h = commitmentOf(rungId, k, msg.sender, salt);
        uint64 committedAt = commitments[h];
        if (committedAt == 0) revert NoCommitment();
        if (block.number < committedAt + MIN_COMMIT_AGE) revert CommitmentTooNew();
        if (block.number > committedAt + COMMIT_TTL) revert CommitmentExpired();

        if (!KoblitzMul.verify(r.p, r.gx, r.gy, r.n, k, r.qx, r.qy)) revert InvalidKey();

        delete commitments[h];
        r.solved = true;
        // forge-lint: disable-next-line(unsafe-typecast)
        r.solvedBlock = uint64(block.number);
        r.solver = msg.sender;
        ++solvedCount;
        // forge-lint: disable-next-line(unsafe-typecast)
        emit RungSolved(rungId, r.bits, msg.sender, uint64(block.number));
    }

    // ---------------------------------------------------------------- reads

    function rungCount() external view returns (uint256) {
        return _rungs.length;
    }

    function rungSolved(uint8 rungId) external view returns (bool solved, uint64 solvedBlock, address solver) {
        Packed storage r = _rung(rungId);
        return (r.solved, r.solvedBlock, r.solver);
    }

    function rung(uint8 rungId) external view returns (Rung memory) {
        Packed storage r = _rung(rungId);
        return Rung({
            config: RungConfig({
                bits: r.bits,
                curve: Curve({p: r.p, n: r.n, b: r.b, gx: r.gx, gy: r.gy}),
                counter: r.counter,
                qx: r.qx,
                qy: r.qy
            }),
            solved: r.solved,
            solvedBlock: r.solvedBlock,
            solver: r.solver
        });
    }

    // ---------------------------------------------------------------- internals

    function _rung(uint8 rungId) internal view returns (Packed storage) {
        if (rungId >= _rungs.length) revert UnknownRung(rungId);
        return _rungs[rungId];
    }

    /// @dev The order checks make every rung solvable and fairly sized. n must lie in the Hasse interval
    ///      around p + 1, so it is the full group order (cofactor 1) and cannot be shrunk to make a rung easy
    ///      or inflated so that the true key is rejected as k >= n; n * G and n * Q must both be infinity; and
    ///      n != p rules out an anomalous curve, where the discrete log is easy. That n is prime and the
    ///      embedding degree is large are checked off-chain by the generator and the Rust verifier.
    function _checkConfig(uint8 id, RungConfig memory c) internal pure {
        Curve memory cv = c.curve;
        if (cv.p < 5 || cv.p & 1 == 0 || cv.n < 2 || cv.b == 0 || cv.b >= cv.p) revert BadCurve(id);
        if (!_onCurve(cv, cv.gx, cv.gy) || !_onCurve(cv, c.qx, c.qy)) revert BadCurve(id);
        if (c.bits != _bitLength(cv.p) || c.bits > MAX_BITS) revert BadBits(id);
        if (c.counter >= PointDerivation.MAX_COUNTER) revert BadCurve(id);
        uint256 w = 2 * _isqrt(cv.p) + 2;
        if (cv.n == cv.p || cv.n + w < cv.p + 1 || cv.n > cv.p + 1 + w) revert BadOrder(id);
        if (!_killedByN(cv, cv.gx, cv.gy) || !_killedByN(cv, c.qx, c.qy)) revert BadOrder(id);
    }

    /// @dev n * (x, y) is the point at infinity, which KoblitzMul always returns as (0, 1, 0).
    function _killedByN(Curve memory cv, uint256 x, uint256 y) private pure returns (bool) {
        (uint256 rx, uint256 ry, uint256 rz) = KoblitzMul.mul(cv.p, x, y, cv.n);
        return rx == 0 && ry == 1 && rz == 0;
    }

    /// @dev Floor of the square root, by Newton's method. Inputs are below 2^96.
    function _isqrt(uint256 v) private pure returns (uint256 x) {
        if (v < 2) return v;
        x = v;
        uint256 y = (x + 1) >> 1;
        while (y < x) {
            x = y;
            y = (x + v / x) >> 1;
        }
    }

    /// @dev The training seed: the same construction as the lamp, under a training-only domain tag.
    function _seed(uint8 rungId) internal view returns (bytes32) {
        return keccak256(abi.encode(TRAINING_DOMAIN, block.chainid, rungId, BEACON));
    }

    /// @dev Virtual only so tests can install points with known keys; the deployed contract never overrides it.
    function _checkDerivation(uint8 id, RungConfig memory c) internal view virtual {
        PointDerivation.check(_seed(id), c.curve.p, c.curve.b, c.counter, c.qx, c.qy);
    }

    function _onCurve(Curve memory cv, uint256 x, uint256 y) private pure returns (bool) {
        return x < cv.p && y < cv.p && mulmod(y, y, cv.p) == PointDerivation.rhs(x, cv.b, cv.p);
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

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyLamp} from "../../src/DavyLamp.sol";
import {IDavyLamp} from "../../src/interfaces/IDavyLamp.sol";
import {KoblitzMul} from "../../src/verifiers/KoblitzMul.sol";
import {Vectors as V} from "../bench/Vectors.sol";
import {DerivedPoints as D} from "./DerivedPoints.sol";
import {DrandVectors} from "./DrandVectors.sol";

/// @dev Test-only lamp that accepts any on-curve point, so rungs can use points whose keys are known.
///      Everything else, including the claim flow, is the production contract.
contract KnownKeyLamp is DavyLamp {
    constructor(RungConfig[] memory configs) DavyLamp(DrandVectors.ROUND_1, DrandVectors.SIG_1, configs) {}

    function _checkDerivation(uint8, RungConfig memory) internal pure override {}
}

/// @dev Curve indices: 0 to 3 are the armed SEC 2 curves (160, 192, 224, 256 bits), 4 and 5 the warning curves
///      (112 and 128 bits). In the full layouts a rung's id equals its curve index.
abstract contract LampFixtures {
    /// @dev Keys for the warning curves' known-key points; any value in [1, n - 1] works.
    uint256 internal constant WARN112_K = 0x1234567890abcdef1234567890ab;
    uint256 internal constant WARN128_K = 0xfedcba0987654321fedcba0987654321;

    function curve(uint256 i) internal pure returns (DavyLamp.Curve memory) {
        if (i == 4) return DavyLamp.Curve(D.WARN112_P, D.WARN112_N, D.WARN112_B, D.WARN112_GX, D.WARN112_GY);
        if (i == 5) return DavyLamp.Curve(D.WARN128_P, D.WARN128_N, D.WARN128_B, D.WARN128_GX, D.WARN128_GY);
        if (i == 0) return DavyLamp.Curve(V.SECP160K1_P, V.SECP160K1_N, V.SECP160K1_B, V.SECP160K1_GX, V.SECP160K1_GY);
        if (i == 1) return DavyLamp.Curve(V.SECP192K1_P, V.SECP192K1_N, V.SECP192K1_B, V.SECP192K1_GX, V.SECP192K1_GY);
        if (i == 2) return DavyLamp.Curve(V.SECP224K1_P, V.SECP224K1_N, V.SECP224K1_B, V.SECP224K1_GX, V.SECP224K1_GY);
        return DavyLamp.Curve(V.SECP256K1_P, V.SECP256K1_N, V.SECP256K1_B, V.SECP256K1_GX, V.SECP256K1_GY);
    }

    function bitsOf(uint256 i) internal pure returns (uint16) {
        return [uint16(160), 192, 224, 256, 112, 128][i];
    }

    /// @dev Known private key of the bench point on curve i.
    function knownK(uint256 i) internal pure returns (uint256) {
        return [V.SECP160K1_K, V.SECP192K1_K, V.SECP224K1_K, V.SECP256K1_K, WARN112_K, WARN128_K][i];
    }

    function knownQ(uint256 i) internal pure returns (uint256, uint256) {
        if (i >= 4) {
            DavyLamp.Curve memory c = curve(i);
            (uint256 x, uint256 y, uint256 z) = KoblitzMul.mul(c.p, c.gx, c.gy, knownK(i));
            uint256 zi = _powmod(z, c.p - 2, c.p);
            uint256 zi2 = mulmod(zi, zi, c.p);
            return (mulmod(x, zi2, c.p), mulmod(y, mulmod(zi2, zi, c.p), c.p));
        }
        if (i == 0) return (V.SECP160K1_QX, V.SECP160K1_QY);
        if (i == 1) return (V.SECP192K1_QX, V.SECP192K1_QY);
        if (i == 2) return (V.SECP224K1_QX, V.SECP224K1_QY);
        return (V.SECP256K1_QX, V.SECP256K1_QY);
    }

    function derivedQ(uint256 i) internal pure returns (uint256 counter, uint256 qx, uint256 qy) {
        if (i == 4) return (D.WARN112_COUNTER, D.WARN112_QX, D.WARN112_QY);
        if (i == 5) return (D.WARN128_COUNTER, D.WARN128_QX, D.WARN128_QY);
        if (i == 0) return (D.SECP160K1_COUNTER, D.SECP160K1_QX, D.SECP160K1_QY);
        if (i == 1) return (D.SECP192K1_COUNTER, D.SECP192K1_QX, D.SECP192K1_QY);
        if (i == 2) return (D.SECP224K1_COUNTER, D.SECP224K1_QX, D.SECP224K1_QY);
        return (D.SECP256K1_COUNTER, D.SECP256K1_QX, D.SECP256K1_QY);
    }

    /// @dev Armed rungs 1 to 4 on the four curves, with known keys.
    function knownArmed() internal pure returns (DavyLamp.RungConfig[] memory cs) {
        cs = new DavyLamp.RungConfig[](4);
        for (uint256 i = 0; i < 4; ++i) {
            (uint256 qx, uint256 qy) = knownQ(i);
            cs[i] = DavyLamp.RungConfig({
                bits: bitsOf(i),
                tier: IDavyLamp.Tier.Armed,
                // forge-lint: disable-next-line(unsafe-typecast)
                level: uint8(i + 1),
                useEcrecover: i == 3,
                curve: curve(i),
                counter: 0,
                qx: qx,
                qy: qy
            });
        }
    }

    /// @dev The production layout: armed rungs 1 to 4 on derived points nobody knows the keys of.
    function derivedArmed() internal pure returns (DavyLamp.RungConfig[] memory cs) {
        cs = new DavyLamp.RungConfig[](4);
        for (uint256 i = 0; i < 4; ++i) {
            (uint256 counter, uint256 qx, uint256 qy) = derivedQ(i);
            cs[i] = DavyLamp.RungConfig({
                bits: bitsOf(i),
                tier: IDavyLamp.Tier.Armed,
                // forge-lint: disable-next-line(unsafe-typecast)
                level: uint8(i + 1),
                useEcrecover: i == 3,
                curve: curve(i),
                counter: counter,
                qx: qx,
                qy: qy
            });
        }
    }

    /// @dev Rung i of the mainnet layout: armed levels 1 to 4 on curves 0 to 3, warning levels 1 and 2 on 4 and 5.
    function rungAt(uint256 i, bool known) internal pure returns (DavyLamp.RungConfig memory) {
        uint256 counter;
        uint256 qx;
        uint256 qy;
        if (known) (qx, qy) = knownQ(i);
        else (counter, qx, qy) = derivedQ(i);
        return DavyLamp.RungConfig({
            bits: bitsOf(i),
            tier: i < 4 ? IDavyLamp.Tier.Armed : IDavyLamp.Tier.Warning,
            // forge-lint: disable-next-line(unsafe-typecast)
            level: uint8(i < 4 ? i + 1 : i - 3),
            useEcrecover: i == 3,
            curve: curve(i),
            counter: counter,
            qx: qx,
            qy: qy
        });
    }

    /// @dev All six rungs with known keys.
    function knownFull() internal pure returns (DavyLamp.RungConfig[] memory cs) {
        cs = new DavyLamp.RungConfig[](6);
        for (uint256 i = 0; i < 6; ++i) {
            cs[i] = rungAt(i, true);
        }
    }

    /// @dev The mainnet layout on derived points: four armed and two warning rungs.
    function derivedFull() internal pure returns (DavyLamp.RungConfig[] memory cs) {
        cs = new DavyLamp.RungConfig[](6);
        for (uint256 i = 0; i < 6; ++i) {
            cs[i] = rungAt(i, false);
        }
    }

    function _powmod(uint256 b, uint256 e, uint256 m) private pure returns (uint256 r) {
        r = 1;
        b %= m;
        while (e != 0) {
            if (e & 1 == 1) r = mulmod(r, b, m);
            b = mulmod(b, b, m);
            e >>= 1;
        }
    }
}

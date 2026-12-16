// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyLamp} from "../../src/DavyLamp.sol";
import {IDavyLamp} from "../../src/interfaces/IDavyLamp.sol";
import {Vectors as V} from "../bench/Vectors.sol";
import {DerivedPoints as D} from "./DerivedPoints.sol";
import {DrandVectors} from "./DrandVectors.sol";

/// @dev Test-only lamp that accepts any on-curve point, so rungs can use points whose keys are known.
///      Everything else, including the claim flow, is the production contract.
contract KnownKeyLamp is DavyLamp {
    constructor(RungConfig[] memory configs) DavyLamp(DrandVectors.ROUND_1, DrandVectors.SIG_1, configs) {}

    function _checkDerivation(uint8, RungConfig memory) internal pure override {}
}

abstract contract LampFixtures {
    function curve(uint256 i) internal pure returns (DavyLamp.Curve memory) {
        if (i == 0) return DavyLamp.Curve(V.SECP160K1_P, V.SECP160K1_N, V.SECP160K1_B, V.SECP160K1_GX, V.SECP160K1_GY);
        if (i == 1) return DavyLamp.Curve(V.SECP192K1_P, V.SECP192K1_N, V.SECP192K1_B, V.SECP192K1_GX, V.SECP192K1_GY);
        if (i == 2) return DavyLamp.Curve(V.SECP224K1_P, V.SECP224K1_N, V.SECP224K1_B, V.SECP224K1_GX, V.SECP224K1_GY);
        return DavyLamp.Curve(V.SECP256K1_P, V.SECP256K1_N, V.SECP256K1_B, V.SECP256K1_GX, V.SECP256K1_GY);
    }

    function bitsOf(uint256 i) internal pure returns (uint16) {
        return [uint16(160), 192, 224, 256][i];
    }

    /// @dev Known private key of the bench point on curve i.
    function knownK(uint256 i) internal pure returns (uint256) {
        return [V.SECP160K1_K, V.SECP192K1_K, V.SECP224K1_K, V.SECP256K1_K][i];
    }

    function knownQ(uint256 i) internal pure returns (uint256, uint256) {
        if (i == 0) return (V.SECP160K1_QX, V.SECP160K1_QY);
        if (i == 1) return (V.SECP192K1_QX, V.SECP192K1_QY);
        if (i == 2) return (V.SECP224K1_QX, V.SECP224K1_QY);
        return (V.SECP256K1_QX, V.SECP256K1_QY);
    }

    function derivedQ(uint256 i) internal pure returns (uint256 counter, uint256 qx, uint256 qy) {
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
}

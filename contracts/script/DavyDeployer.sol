// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {DavyLamp} from "../src/DavyLamp.sol";
import {IDavyLamp} from "../src/interfaces/IDavyLamp.sol";
import {IDavyLampSignal} from "../src/interfaces/IDavyLampSignal.sol";
import {DavyLampMirror} from "../src/mirrors/DavyLampMirror.sol";
import {DavyLampArbitrumRelay} from "../src/relay/DavyLampArbitrumRelay.sol";
import {IArbitrumInbox} from "../src/relay/IArbitrumInbox.sol";
import {DavyLampOpMirror} from "../src/mirrors/DavyLampOpMirror.sol";
import {DavyLampOpRelay} from "../src/relay/DavyLampOpRelay.sol";
import {ICrossDomainMessenger} from "../src/relay/ICrossDomainMessenger.sol";

interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
}

/// @notice Deployment steps shared by script/Deploy.s.sol (broadcast) and test/deploy (fork dry run). Inputs
///         come from deployments/<network>.json, written by script/deploy-config.ts. Every contract goes
///         through CreateX CREATE3 with a salt bound to the deployer, and every resulting address must equal
///         the one predicted in that file, or the step reverts before anything is broadcast.
abstract contract DavyDeployer {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    ICreateX internal constant CREATEX = ICreateX(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    struct Target {
        string name;
        uint256 chainId;
        /// @dev OP Stack (messenger) instead of Arbitrum (inbox). Files written before Base was added have no
        ///      `kind` and are all Arbitrum.
        bool op;
        address inbox;
        address messenger;
        bytes32 relaySalt;
        address relay;
        bytes32 mirrorSalt;
        address mirror;
    }

    error AddressMismatch(string what, address expected, address actual);
    error UnknownChain(uint256 chainId);
    error ExistingDiffers(string what);

    function _config(string memory network) internal view returns (string memory) {
        return VM.readFile(string.concat(VM.projectRoot(), "/deployments/", network, ".json"));
    }

    function _deployer(string memory json) internal pure returns (address) {
        return VM.parseJsonAddress(json, ".deployer");
    }

    function _l1ChainId(string memory json) internal pure returns (uint256) {
        return VM.parseJsonUint(json, ".l1ChainId");
    }

    function _count(string memory json, string memory key) private view returns (uint256 n) {
        while (VM.keyExistsJson(json, string.concat(key, "[", VM.toString(n), "]"))) {
            ++n;
        }
    }

    function _targets(string memory json) internal view returns (Target[] memory ts) {
        uint256 count = _count(json, ".targets");
        ts = new Target[](count);
        for (uint256 i = 0; i < count; ++i) {
            string memory k = string.concat(".targets[", VM.toString(i), "]");
            ts[i] = Target({
                name: VM.parseJsonString(json, string.concat(k, ".name")),
                chainId: VM.parseJsonUint(json, string.concat(k, ".chainId")),
                op: VM.keyExistsJson(json, string.concat(k, ".kind"))
                    && keccak256(bytes(VM.parseJsonString(json, string.concat(k, ".kind")))) == keccak256("op"),
                inbox: VM.parseJsonAddress(json, string.concat(k, ".inbox")),
                messenger: VM.keyExistsJson(json, string.concat(k, ".messenger"))
                    ? VM.parseJsonAddress(json, string.concat(k, ".messenger"))
                    : address(0),
                relaySalt: VM.parseJsonBytes32(json, string.concat(k, ".relaySalt")),
                relay: VM.parseJsonAddress(json, string.concat(k, ".relay")),
                mirrorSalt: VM.parseJsonBytes32(json, string.concat(k, ".mirrorSalt")),
                mirror: VM.parseJsonAddress(json, string.concat(k, ".mirror"))
            });
        }
    }

    function _rungs(string memory json) internal view returns (DavyLamp.RungConfig[] memory cs) {
        uint256 count = _count(json, ".rungs");
        cs = new DavyLamp.RungConfig[](count);
        for (uint256 i = 0; i < count; ++i) {
            string memory k = string.concat(".rungs[", VM.toString(i), "]");
            cs[i] = DavyLamp.RungConfig({
                bits: uint16(VM.parseJsonUint(json, string.concat(k, ".bits"))),
                tier: IDavyLamp.Tier(VM.parseJsonUint(json, string.concat(k, ".tier"))),
                level: uint8(VM.parseJsonUint(json, string.concat(k, ".level"))),
                useEcrecover: VM.parseJsonBool(json, string.concat(k, ".useEcrecover")),
                curve: DavyLamp.Curve({
                    p: VM.parseJsonUint(json, string.concat(k, ".p")),
                    n: VM.parseJsonUint(json, string.concat(k, ".n")),
                    b: VM.parseJsonUint(json, string.concat(k, ".b")),
                    gx: VM.parseJsonUint(json, string.concat(k, ".gx")),
                    gy: VM.parseJsonUint(json, string.concat(k, ".gy"))
                }),
                counter: VM.parseJsonUint(json, string.concat(k, ".counter")),
                qx: VM.parseJsonUint(json, string.concat(k, ".qx")),
                qy: VM.parseJsonUint(json, string.concat(k, ".qy"))
            });
        }
    }

    function _create3(string memory what, bytes32 salt, bytes memory initCode, address expected)
        private
        returns (address deployed)
    {
        if (expected.code.length != 0) return expected;
        deployed = CREATEX.deployCreate3(salt, initCode);
        if (deployed != expected) revert AddressMismatch(what, expected, deployed);
    }

    /// @notice On Ethereum: the lamp, then one relay per L2. Skips what is already deployed, after checking
    ///         that it is what the file describes.
    function _deployL1(string memory json) internal returns (address lamp, address[] memory relays) {
        lamp = VM.parseJsonAddress(json, ".lamp.address");
        uint64 round = uint64(VM.parseJsonUint(json, ".beacon.round"));
        if (lamp.code.length != 0) {
            if (DavyLamp(payable(lamp)).BEACON_ROUND() != round) revert ExistingDiffers("lamp");
        } else {
            bytes memory init = abi.encodePacked(
                type(DavyLamp).creationCode,
                abi.encode(round, VM.parseJsonBytes(json, ".beacon.signature"), _rungs(json))
            );
            _create3("lamp", VM.parseJsonBytes32(json, ".lamp.salt"), init, lamp);
        }
        Target[] memory ts = _targets(json);
        relays = new address[](ts.length);
        for (uint256 i = 0; i < ts.length; ++i) {
            Target memory t = ts[i];
            if (t.op) {
                if (t.relay.code.length != 0) {
                    DavyLampOpRelay r = DavyLampOpRelay(t.relay);
                    if (address(r.LAMP()) != lamp || address(r.MESSENGER()) != t.messenger || r.MIRROR() != t.mirror) {
                        revert ExistingDiffers(t.name);
                    }
                }
                bytes memory opInit = abi.encodePacked(
                    type(DavyLampOpRelay).creationCode,
                    abi.encode(IDavyLampSignal(lamp), ICrossDomainMessenger(t.messenger), t.mirror)
                );
                relays[i] = _create3(t.name, t.relaySalt, opInit, t.relay);
                continue;
            }
            if (t.relay.code.length != 0) {
                DavyLampArbitrumRelay r = DavyLampArbitrumRelay(t.relay);
                if (address(r.LAMP()) != lamp || address(r.INBOX()) != t.inbox || r.MIRROR() != t.mirror) {
                    revert ExistingDiffers(t.name);
                }
            }
            bytes memory init = abi.encodePacked(
                type(DavyLampArbitrumRelay).creationCode,
                abi.encode(IDavyLampSignal(lamp), IArbitrumInbox(t.inbox), t.mirror)
            );
            relays[i] = _create3(t.name, t.relaySalt, init, t.relay);
        }
    }

    /// @notice On an L2: the mirror that accepts only this L2's relay.
    function _deployMirror(string memory json, uint256 chainId) internal returns (address) {
        Target[] memory ts = _targets(json);
        for (uint256 i = 0; i < ts.length; ++i) {
            if (ts[i].chainId != chainId) continue;
            Target memory t = ts[i];
            if (t.mirror.code.length != 0) {
                // Both mirror families expose L1_RELAY.
                if (DavyLampMirror(t.mirror).L1_RELAY() != t.relay) revert ExistingDiffers(t.name);
                return t.mirror;
            }
            bytes memory init = t.op
                ? abi.encodePacked(type(DavyLampOpMirror).creationCode, abi.encode(t.relay))
                : abi.encodePacked(type(DavyLampMirror).creationCode, abi.encode(t.relay));
            return _create3(string.concat(t.name, " mirror"), t.mirrorSalt, init, t.mirror);
        }
        revert UnknownChain(chainId);
    }
}

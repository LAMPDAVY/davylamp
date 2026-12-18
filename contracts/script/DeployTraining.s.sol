// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {DavyTrainingGround} from "../src/training/DavyTrainingGround.sol";

interface ICreateXTraining {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
}

/// @notice Deploys the training ground on Ethereum (or Sepolia) through CreateX CREATE3, at the address
///         predicted in deployments/training.<network>.json. Reruns skip it once it exists.
///
///   bun script/training-config.ts testnet --round <n> --deployer <address>       freeze inputs, predict
///   DAVY_NETWORK=testnet forge script script/DeployTraining.s.sol --rpc-url sepolia --account <keystore>
///                                                                                 simulate; add --broadcast
contract DeployTraining is Script {
    ICreateXTraining internal constant CREATEX = ICreateXTraining(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    error AddressMismatch(address expected, address actual);
    error WrongChain(uint256 expected, uint256 actual);
    error ExistingDiffers();

    function run() external {
        string memory network = vm.envOr("DAVY_NETWORK", string("testnet"));
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/deployments/training.", network, ".json"));
        if (block.chainid != vm.parseJsonUint(json, ".chainId")) {
            revert WrongChain(vm.parseJsonUint(json, ".chainId"), block.chainid);
        }
        address expected = vm.parseJsonAddress(json, ".training.address");
        uint64 round = uint64(vm.parseJsonUint(json, ".beacon.round"));
        if (expected.code.length != 0) {
            if (DavyTrainingGround(expected).BEACON_ROUND() != round) revert ExistingDiffers();
            console.log("training ground already deployed", expected);
            return;
        }
        bytes memory init = abi.encodePacked(
            type(DavyTrainingGround).creationCode,
            abi.encode(round, vm.parseJsonBytes(json, ".beacon.signature"), rungs(json))
        );
        vm.startBroadcast(vm.parseJsonAddress(json, ".deployer"));
        address deployed = CREATEX.deployCreate3(vm.parseJsonBytes32(json, ".training.salt"), init);
        vm.stopBroadcast();
        if (deployed != expected) revert AddressMismatch(expected, deployed);
        console.log("training ground", deployed);
    }

    function rungs(string memory json) public view returns (DavyTrainingGround.RungConfig[] memory cs) {
        uint256 count;
        while (vm.keyExistsJson(json, string.concat(".rungs[", vm.toString(count), "]"))) {
            ++count;
        }
        cs = new DavyTrainingGround.RungConfig[](count);
        for (uint256 i = 0; i < count; ++i) {
            string memory k = string.concat(".rungs[", vm.toString(i), "]");
            cs[i] = DavyTrainingGround.RungConfig({
                bits: uint16(vm.parseJsonUint(json, string.concat(k, ".bits"))),
                curve: DavyTrainingGround.Curve({
                    p: vm.parseJsonUint(json, string.concat(k, ".p")),
                    n: vm.parseJsonUint(json, string.concat(k, ".n")),
                    b: vm.parseJsonUint(json, string.concat(k, ".b")),
                    gx: vm.parseJsonUint(json, string.concat(k, ".gx")),
                    gy: vm.parseJsonUint(json, string.concat(k, ".gy"))
                }),
                counter: vm.parseJsonUint(json, string.concat(k, ".counter")),
                qx: vm.parseJsonUint(json, string.concat(k, ".qx")),
                qy: vm.parseJsonUint(json, string.concat(k, ".qy"))
            });
        }
    }
}

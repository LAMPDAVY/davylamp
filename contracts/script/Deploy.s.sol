// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {DavyDeployer} from "./DavyDeployer.sol";

/// @notice Deploys Davy on the chain the RPC points at: on Ethereum (or Sepolia) the lamp and the relays, on an
///         L2 its mirror. Run it once per chain, Ethereum first; reruns skip what exists.
///
///   bun script/deploy-config.ts testnet --round <n> --deployer <address>     freeze inputs, predict addresses
///   DAVY_NETWORK=testnet forge script script/Deploy.s.sol --rpc-url sepolia --account <keystore> \
///       --gas-estimate-multiplier 110                                          simulate; add --broadcast to send
///
/// Keep the multiplier at 110: the lamp's deployment needs about 12 million gas where creating contracts is
/// priced as on Sepolia today, and the default 130 would ask for more than the 16,777,216 a transaction may
/// use since EIP-7825, so nodes would refuse it.
///   DAVY_NETWORK=testnet forge script script/Deploy.s.sol --rpc-url <l2> --account <keystore> --broadcast
///
/// The deployer must be the address the file was generated for, or every step reverts in simulation.
contract Deploy is Script, DavyDeployer {
    function run() external {
        string memory json = _config(vm.envOr("DAVY_NETWORK", string("testnet")));
        address deployer = _deployer(json);
        vm.startBroadcast(deployer);
        if (block.chainid == _l1ChainId(json)) {
            (address lamp, address[] memory relays) = _deployL1(json);
            console.log("lamp", lamp);
            for (uint256 i = 0; i < relays.length; ++i) {
                console.log("relay", relays[i]);
            }
        } else {
            console.log("mirror", _deployMirror(json, block.chainid));
        }
        vm.stopBroadcast();
    }
}

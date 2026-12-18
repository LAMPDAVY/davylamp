// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {GuardedVault} from "../src/examples/GuardedVault.sol";
import {IDavyLampSignal} from "../src/interfaces/IDavyLampSignal.sol";

interface ICreateXVault {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
}

/// @notice Deploys the example GuardedVault on an L2 testnet against the lamp's copy there, through CreateX
///         CREATE3, so it has the same address on Arbitrum Sepolia and Robinhood Chain testnet. A demo for the
///         integrator quickstart (site /integrate): testnet only, not audited, never for real funds.
///
///   forge script script/DeployExampleVault.s.sol --rpc-url <arbitrum sepolia or robinhood testnet> \
///       --private-key <deployer> --broadcast
contract DeployExampleVault is Script {
    ICreateXVault internal constant CREATEX = ICreateXVault(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);
    /// @notice The lamp's copy, at the same address on both testnets.
    address internal constant MIRROR = 0xD80760d0D52D41F6D7e552000b30321c78Cd4816;
    /// @notice Twice the keeper's weekly heartbeat, as DavyGuard recommends for an L2.
    uint256 internal constant MAX_AGE = 14 days;

    error WrongChain(uint256 chainId);
    error NoMirror();

    function run() external returns (address vault) {
        if (block.chainid != 421_614 && block.chainid != 46_630) revert WrongChain(block.chainid);
        if (MIRROR.code.length == 0) revert NoMirror();
        address deployer = msg.sender;
        // Permissioned CreateX salt: the deployer, 0x00 (same address on every chain), then a label.
        bytes32 salt = bytes32(abi.encodePacked(deployer, bytes1(0x00), bytes11("vault.v1")));
        bytes memory init =
            abi.encodePacked(type(GuardedVault).creationCode, abi.encode(IDavyLampSignal(MIRROR), MAX_AGE));
        vm.startBroadcast(deployer);
        vault = CREATEX.deployCreate3(salt, init);
        vm.stopBroadcast();
        console.log("GuardedVault", vault);
    }
}

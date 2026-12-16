// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

// Compiles Safe v1.4.1 (legacy code generator, see foundry.toml) so tests can deploy it with vm.deployCode
// without importing it, which would pull the tests themselves out of via-IR.
import {Safe} from "safe-smart-account/Safe.sol";
import {SafeProxyFactory} from "safe-smart-account/proxies/SafeProxyFactory.sol";

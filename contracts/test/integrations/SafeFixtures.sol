// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {Operation} from "../../src/integrations/safe/ISafeInterfaces.sol";

/// @dev The Safe v1.4.1 functions the tests call, declared locally (Safe's own Enum encodes as uint8).
interface ISafe {
    function setup(
        address[] calldata owners,
        uint256 threshold,
        address to,
        bytes calldata data,
        address fallbackHandler,
        address paymentToken,
        uint256 payment,
        address payable paymentReceiver
    ) external;
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes calldata signatures
    ) external payable returns (bool);
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, Operation operation)
        external
        returns (bool);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 nonce
    ) external view returns (bytes32);
    function nonce() external view returns (uint256);
    function enableModule(address module) external;
    function disableModule(address prevModule, address module) external;
    function setGuard(address guard) external;
    function isModuleEnabled(address module) external view returns (bool);
    function addOwnerWithThreshold(address owner, uint256 threshold) external;
    function isOwner(address owner) external view returns (bool);
}

interface ISafeProxyFactory {
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

/// @dev Minimal stand-in for a Zodiac Delay modifier: enabled modules queue transactions, anyone executes the
///      next one after the cooldown, and the Safe (its owner) can change the cooldown or skip queued entries.
contract TestDelay {
    struct Queued {
        address to;
        uint256 value;
        bytes data;
        Operation operation;
        uint256 queuedAt;
    }

    address public immutable avatar;
    uint256 public txCooldown;
    uint256 public txNonce;
    mapping(address => bool) public modules;
    Queued[] internal queue;

    constructor(address safe, uint256 cooldown) {
        avatar = safe;
        txCooldown = cooldown;
        modules[safe] = true;
    }

    function execTransactionFromModule(address to, uint256 value, bytes calldata data, Operation operation)
        external
        returns (bool)
    {
        require(modules[msg.sender], "not a module");
        queue.push(Queued(to, value, data, operation, block.timestamp));
        return true;
    }

    function executeNextTx() external {
        Queued storage q = queue[txNonce];
        require(block.timestamp >= q.queuedAt + txCooldown, "cooldown");
        txNonce++;
        require(ISafe(avatar).execTransactionFromModule(q.to, q.value, q.data, q.operation), "module tx failed");
    }

    function setTxCooldown(uint256 cooldown) external {
        require(msg.sender == avatar, "only the Safe");
        txCooldown = cooldown;
    }

    function setTxNonce(uint256 n) external {
        require(msg.sender == avatar, "only the Safe");
        txNonce = n;
    }

    function queueLength() external view returns (uint256) {
        return queue.length;
    }
}

abstract contract SafeFixtures is Test {
    uint256[3] internal ownerKeys = [uint256(0xA11CE), 0xB0B, 0xCA401];
    address[] internal owners;

    function _createSafe(address singleton, address factory) internal returns (ISafe safe) {
        for (uint256 i = 0; i < 3; ++i) {
            owners.push(vm.addr(ownerKeys[i]));
        }
        bytes memory init =
            abi.encodeCall(ISafe.setup, (owners, 2, address(0), "", address(0), address(0), 0, payable(address(0))));
        safe = ISafe(ISafeProxyFactory(factory).createProxyWithNonce(singleton, init, 1));
    }

    /// @dev Two owner signatures over a Safe transaction, sorted by owner address as Safe requires.
    function _sign(ISafe safe, address to, uint256 value, bytes memory data, Operation op)
        internal
        view
        returns (bytes memory sigs)
    {
        bytes32 h = safe.getTransactionHash(to, value, data, op, 0, 0, 0, address(0), address(0), safe.nonce());
        uint256 a = ownerKeys[0];
        uint256 b = ownerKeys[1];
        if (vm.addr(a) > vm.addr(b)) (a, b) = (b, a);
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(a, h);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(b, h);
        sigs = abi.encodePacked(r1, s1, v1, r2, s2, v2);
    }

    function _exec(ISafe safe, address to, uint256 value, bytes memory data, Operation op) internal {
        bytes memory sigs = _sign(safe, to, value, data, op);
        safe.execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function _self(ISafe safe, bytes memory data) internal {
        _exec(safe, address(safe), 0, data, Operation.Call);
    }
}

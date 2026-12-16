// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @dev Safe's operation type: 0 call, 1 delegatecall. ABI-encoded as uint8, so selectors match Safe's own.
enum Operation {
    Call,
    DelegateCall
}

/// @notice Safe v1.3 to v1.5 transaction guard, as declared in Safe's GuardManager. Interface id 0xe6d7a83a.
interface ISafeTransactionGuard {
    function checkTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes calldata signatures,
        address msgSender
    ) external;

    function checkAfterExecution(bytes32 txHash, bool success) external;
}

interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

/// @notice The parts of a Safe the guard reads.
interface ISafeModules {
    function isModuleEnabled(address module) external view returns (bool);
}

/// @notice The parts of a Zodiac Delay modifier the guard relies on. On the Delay, a call from an enabled module
///         to `execTransactionFromModule` queues a transaction; anyone executes it after `txCooldown` seconds.
interface IDelayModifier {
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, Operation operation)
        external
        returns (bool success);

    function txCooldown() external view returns (uint256);
}

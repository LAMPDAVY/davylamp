// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyGuard} from "../../guard/DavyGuard.sol";
import {IDavyLampSignal} from "../../interfaces/IDavyLampSignal.sol";
import {IDelayModifier, IERC165, ISafeModules, ISafeTransactionGuard, Operation} from "./ISafeInterfaces.sol";

/// @title DavySafeGuard
/// @notice A Safe transaction guard that puts every owner-signed transaction behind a timelock once the Davy
///         Lamp reaches a threat level. Below that level the Safe works exactly as before.
/// @dev At or above `THREAT_LIMIT`, or while an L2 mirror is stale, the owners' ECDSA signatures may be
///      forgeable. The guard then accepts only one kind of owner-signed transaction: a plain call that queues a
///      transaction into the Safe's Delay modifier, which executes it after the cooldown. Everything else
///      reverts, including changing the guard, the owners or the modules directly. Whoever can still act
///      during the cooldown (a post-quantum signer module, a security council, the community) can cancel a
///      forged transaction before it runs; how is the Safe's choice, set on the Delay.
///
///      Module transactions do not pass through guards in Safe, so the Delay and any post-quantum module keep
///      working. Removing this guard is itself a Safe transaction, so at high threat it too must wait out the
///      cooldown.
///
///      Fails closed: a stale mirror counts as a threat; a Delay that is not enabled on the Safe, or whose
///      cooldown is below `MIN_COOLDOWN`, blocks owner-signed transactions entirely.
contract DavySafeGuard is DavyGuard, ISafeTransactionGuard, IERC165 {
    /// @notice Safe's own guard interface id (GuardManager, `type(Guard).interfaceId`).
    bytes4 public constant SAFE_GUARD_INTERFACE_ID = 0xe6d7a83a;

    address public immutable SAFE;
    IDelayModifier public immutable DELAY;
    uint256 public immutable MIN_COOLDOWN;
    uint8 public immutable THREAT_LIMIT;

    error NotTheSafe(address caller);
    error OnlyQueueIntoDelay();
    error DelayNotEnabled();
    error CooldownTooShort(uint256 cooldown, uint256 minimum);
    error BadConfig();

    /// @param signal The lamp on Ethereum, or its mirror on an L2.
    /// @param maxAge 0 for the lamp; for a mirror, the largest acceptable age of its last Ethereum reading.
    /// @param safe The one Safe this guard serves.
    /// @param delay The Safe's Delay modifier.
    /// @param minCooldown The shortest Delay cooldown the guard accepts at high threat, in seconds.
    /// @param threatLimit The threat level at which the timelock becomes mandatory, usually 1.
    constructor(
        IDavyLampSignal signal,
        uint256 maxAge,
        address safe,
        IDelayModifier delay,
        uint256 minCooldown,
        uint8 threatLimit
    ) DavyGuard(signal, maxAge) {
        if (safe == address(0) || address(delay) == address(0) || minCooldown == 0 || threatLimit == 0) {
            revert BadConfig();
        }
        SAFE = safe;
        DELAY = delay;
        MIN_COOLDOWN = minCooldown;
        THREAT_LIMIT = threatLimit;
    }

    /// @notice Whether owner-signed transactions currently have to go through the Delay.
    function timelockRequired() public view returns (bool) {
        return !_threatBelow(THREAT_LIMIT);
    }

    function checkTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        Operation operation,
        uint256,
        uint256,
        uint256,
        address,
        address payable,
        bytes calldata,
        address
    ) external view override {
        if (msg.sender != SAFE) revert NotTheSafe(msg.sender);
        if (!timelockRequired()) return;

        if (
            to != address(DELAY) || value != 0 || operation != Operation.Call || data.length < 4
                || bytes4(data[:4]) != IDelayModifier.execTransactionFromModule.selector
        ) revert OnlyQueueIntoDelay();
        if (!ISafeModules(SAFE).isModuleEnabled(address(DELAY))) revert DelayNotEnabled();
        uint256 cooldown = DELAY.txCooldown();
        if (cooldown < MIN_COOLDOWN) revert CooldownTooShort(cooldown, MIN_COOLDOWN);
    }

    /// @dev Nothing to check after execution; Safe requires the function.
    // forge-lint: disable-next-line(empty-block)
    function checkAfterExecution(bytes32, bool) external pure override {}

    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return interfaceId == SAFE_GUARD_INTERFACE_ID || interfaceId == type(IERC165).interfaceId;
    }
}

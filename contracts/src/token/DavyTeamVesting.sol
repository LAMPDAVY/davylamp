// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title DavyTeamVesting
/// @notice Locks the team's $DAVY and releases it on a fixed schedule: nothing before START, then linearly
///         over DURATION. Everything is immutable: no owner, no admin, no way to change the beneficiary,
///         the schedule or the token, and no way to take tokens out other than release() to BENEFICIARY.
///         Anyone may call release(); the tokens can only go to BENEFICIARY.
/// @dev    Tokens sent here later vest on the same schedule. Not part of the lamp and outside the audit scope:
///         the token is kept off the security path.
contract DavyTeamVesting {
    IERC20Minimal public immutable TOKEN;
    address public immutable BENEFICIARY;
    uint64 public immutable START;
    uint64 public immutable DURATION;

    uint256 public released;

    event Released(address indexed beneficiary, uint256 amount);

    error ZeroAddress();
    error ZeroDuration();
    error NothingToRelease();
    error TransferFailed();

    constructor(address token, address beneficiary, uint64 start, uint64 duration) {
        if (token == address(0) || beneficiary == address(0)) revert ZeroAddress();
        if (duration == 0) revert ZeroDuration();
        TOKEN = IERC20Minimal(token);
        BENEFICIARY = beneficiary;
        START = start;
        DURATION = duration;
    }

    /// @notice First moment nothing is locked any more.
    function end() public view returns (uint256) {
        return uint256(START) + DURATION;
    }

    /// @notice Tokens vested by `timestamp`, counting what was already released.
    function vestedAmount(uint256 timestamp) public view returns (uint256) {
        // A vesting schedule is a comparison with time; a few seconds of validator drift move a few seconds
        // of a year-long schedule.
        // slither-disable-start timestamp
        uint256 total = TOKEN.balanceOf(address(this)) + released;
        if (timestamp < START) return 0;
        if (timestamp >= end()) return total;
        return (total * (timestamp - START)) / DURATION;
        // slither-disable-end timestamp
    }

    /// @notice Tokens that release() would send now.
    function releasable() public view returns (uint256) {
        return vestedAmount(block.timestamp) - released;
    }

    /// @notice Sends every vested, unreleased token to BENEFICIARY.
    function release() external {
        // `released` is written before the call, and the only call goes to TOKEN, which cannot change what this
        // contract owes; a zero check on an amount is not a balance check.
        // slither-disable-start reentrancy-balance,incorrect-equality,timestamp
        uint256 amount = releasable();
        if (amount == 0) revert NothingToRelease();
        released += amount;
        emit Released(BENEFICIARY, amount);
        (bool ok, bytes memory data) =
            address(TOKEN).call(abi.encodeCall(IERC20Minimal.transfer, (BENEFICIARY, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        // slither-disable-end reentrancy-balance,incorrect-equality,timestamp
    }
}

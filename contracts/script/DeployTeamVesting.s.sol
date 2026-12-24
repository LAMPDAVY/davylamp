// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {DavyTeamVesting, IERC20Minimal} from "../src/token/DavyTeamVesting.sol";

/// @notice Deploys DavyTeamVesting for $DAVY on Robinhood Chain and moves the team's tokens into it in the
///         same broadcast. Run it from the wallet that holds the team's tokens:
///
///   forge script script/DeployTeamVesting.s.sol --rpc-url https://robinhood.drpc.org \
///     --account <keystore> --sender <team wallet> --broadcast
///
///         Defaults: beneficiary = the sender, amount = the sender's whole $DAVY balance, nothing unlocks
///         before 90 days after the token's launch, then linearly over 365 days.
///         Override with TEAM_VESTING_BENEFICIARY and TEAM_VESTING_AMOUNT (in wei).
contract DeployTeamVesting is Script {
    address internal constant DAVY = 0xda9CDCe634cA76A8FCeCd475E26A122a6c030d4b;
    /// @dev Timestamp of block 144962578 on Robinhood Chain, which minted $DAVY (2026-12-23 15:15:51 UTC).
    uint64 internal constant LAUNCH = 1798038951;
    uint64 internal constant CLIFF = 90 days;
    uint64 internal constant DURATION = 365 days;

    function run() external returns (DavyTeamVesting) {
        address sender = msg.sender;
        return deploy(
            sender,
            vm.envOr("TEAM_VESTING_BENEFICIARY", sender),
            vm.envOr("TEAM_VESTING_AMOUNT", IERC20Minimal(DAVY).balanceOf(sender))
        );
    }

    /// @notice Deploys the vesting contract and moves `amount` $DAVY from `sender` into it.
    function deploy(address sender, address beneficiary, uint256 amount) public returns (DavyTeamVesting vesting) {
        require(block.chainid == 4663, "DeployTeamVesting: Robinhood Chain only");
        require(amount > 0, "DeployTeamVesting: nothing to lock");

        vm.startBroadcast(sender);
        vesting = new DavyTeamVesting(DAVY, beneficiary, LAUNCH + CLIFF, DURATION);
        require(IERC20Minimal(DAVY).transfer(address(vesting), amount), "DeployTeamVesting: transfer failed");
        vm.stopBroadcast();

        console2.log("vesting", address(vesting));
        console2.log("beneficiary", beneficiary);
        console2.log("locked (wei)", amount);
        console2.log("unlocks from", vesting.START());
        console2.log("fully unlocked at", vesting.end());
    }
}

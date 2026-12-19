// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyDeployer} from "../../script/DavyDeployer.sol";
import {DavyLamp} from "../../src/DavyLamp.sol";
import {DavyLampMirror} from "../../src/mirrors/DavyLampMirror.sol";
import {DavyLampArbitrumRelay} from "../../src/relay/DavyLampArbitrumRelay.sol";
import {IArbitrumInbox} from "../../src/relay/IArbitrumInbox.sol";
import {DavyLampOpRelay} from "../../src/relay/DavyLampOpRelay.sol";

interface IL2Messenger {
    function relayMessage(
        uint256 nonce,
        address sender,
        address target,
        uint256 value,
        uint256 minGasLimit,
        bytes calldata message
    ) external payable;
}

/// @notice Dry run of the testnet deployment on forks of Sepolia, Arbitrum Sepolia, Robinhood Chain testnet
///         and Base Sepolia: the real CreateX, the real Inboxes and messengers, no funds. Deploys the lamp and
///         relays on Sepolia at the predicted addresses, sends a real retryable ticket through each Inbox and a
///         real message through Base's L1 messenger, deploys each mirror at its predicted address, and delivers
///         the payload the way each rollup does: from the relay's alias on Arbitrum chains, through the real L2
///         messenger on Base.
///         Runs when SEPOLIA_RPC_URL is set; the L2 RPCs default to public endpoints.
contract DeployDryRunTest is Test, DavyDeployer {
    uint160 internal constant ALIAS_OFFSET = uint160(0x1111000000000000000000000000000000001111);

    string internal json;
    bool internal enabled;

    function setUp() public {
        enabled = bytes(vm.envOr("SEPOLIA_RPC_URL", string(""))).length != 0;
        if (!enabled) {
            vm.skip(true);
            return;
        }
        // Inputs for a stand-in deployer and a past drand round; the real file is generated for the real
        // deployer and an announced round.
        json = _config("testnet.dry-run");
    }

    function _l2Rpc(uint256 chainId) internal view returns (string memory) {
        if (chainId == 421614) {
            return vm.envOr("ARBITRUM_SEPOLIA_RPC_URL", string("https://sepolia-rollup.arbitrum.io/rpc"));
        }
        if (chainId == 46630) {
            return vm.envOr("ROBINHOOD_TESTNET_RPC_URL", string("https://rpc.testnet.chain.robinhood.com"));
        }
        if (chainId == 84532) return vm.envOr("BASE_SEPOLIA_RPC_URL", string("https://sepolia.base.org"));
        revert UnknownChain(chainId);
    }

    function test_dryRunTestnet() public {
        address deployer = _deployer(json);
        Target[] memory ts = _targets(json);

        // Ethereum side.
        vm.createSelectFork(vm.envString("SEPOLIA_RPC_URL"));
        assertEq(block.chainid, _l1ChainId(json));
        vm.startPrank(deployer);
        (address lamp, address[] memory relays) = _deployL1(json);
        vm.stopPrank();
        assertEq(DavyLamp(payable(lamp)).rungCount(), 6);
        assertEq(DavyLamp(payable(lamp)).threatLevel(), 0);

        // Idempotent: a rerun deploys nothing and checks what exists.
        vm.prank(deployer);
        _deployL1(json);

        bytes[] memory payloads = new bytes[](ts.length);
        uint256 opGasLimit;
        for (uint256 i = 0; i < ts.length; ++i) {
            if (ts[i].op) {
                DavyLampOpRelay opRelay = DavyLampOpRelay(relays[i]);
                payloads[i] = opRelay.payload();
                opGasLimit = opRelay.MIN_GAS_LIMIT();
                vm.prank(makeAddr("keeper"));
                opRelay.relay();
                continue;
            }
            DavyLampArbitrumRelay relay = DavyLampArbitrumRelay(relays[i]);
            payloads[i] = relay.payload();
            uint256 sub =
                IArbitrumInbox(ts[i].inbox).calculateRetryableSubmissionFee(payloads[i].length, block.basefee) * 3;
            uint256 gasLimit = 200_000;
            uint256 fee = 1 gwei;
            address keeper = makeAddr("keeper");
            vm.deal(keeper, 1 ether);
            vm.prank(keeper);
            uint256 ticket = relay.relay{value: sub + gasLimit * fee}(sub, gasLimit, fee);
            assertGt(ticket, 0);
        }

        // L2 side, one fork per target.
        for (uint256 i = 0; i < ts.length; ++i) {
            vm.createSelectFork(_l2Rpc(ts[i].chainId));
            assertEq(block.chainid, ts[i].chainId);
            vm.prank(deployer);
            address mirror = _deployMirror(json, block.chainid);
            assertEq(mirror, ts[i].mirror);
            assertEq(DavyLampMirror(mirror).L1_RELAY(), relays[i]);

            bool ok;
            if (ts[i].op) {
                // The L2 messenger accepts relayMessage from the aliased L1 messenger, as a deposit arrives.
                address aliasedMessenger;
                unchecked {
                    aliasedMessenger = address(uint160(ts[i].messenger) + ALIAS_OFFSET);
                }
                vm.prank(aliasedMessenger);
                IL2Messenger(0x4200000000000000000000000000000000000007)
                    .relayMessage((uint256(1) << 240) | 1, relays[i], mirror, 0, opGasLimit, payloads[i]);
                ok = DavyLampMirror(mirror).observedAt() != 0;
                assertTrue(ok, "delivery through the L2 messenger");
            } else {
                address alias_;
                unchecked {
                    alias_ = address(uint160(relays[i]) + ALIAS_OFFSET);
                }
                vm.prank(alias_);
                (ok,) = mirror.call(payloads[i]);
                assertTrue(ok, "delivery from the alias");
            }
            assertGt(DavyLampMirror(mirror).observedAt(), 0);
            assertEq(DavyLampMirror(mirror).threatLevel(), 0);

            vm.prank(makeAddr("stranger"));
            (ok,) = mirror.call(payloads[i]);
            assertFalse(ok, "anyone else is refused");
        }
    }
}

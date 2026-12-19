// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {DavyLampMirror} from "../../src/mirrors/DavyLampMirror.sol";
import {DavyLampMirrorBase} from "../../src/mirrors/DavyLampMirrorBase.sol";
import {DavyLampArbitrumRelay} from "../../src/relay/DavyLampArbitrumRelay.sol";
import {IArbitrumInbox} from "../../src/relay/IArbitrumInbox.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";
import {KnownKeyLamp, LampFixtures} from "../lamp/LampFixtures.sol";
import {MockInbox} from "./MockInbox.sol";

contract DavyLampRelayTest is Test, LampFixtures {
    uint160 constant OFFSET = uint160(0x1111000000000000000000000000000000001111);
    bytes32 constant SALT = keccak256("salt");

    KnownKeyLamp lamp;
    MockInbox inbox;
    DavyLampArbitrumRelay relay;
    DavyLampMirror mirror;
    address caller = makeAddr("caller");
    address solver = makeAddr("solver");

    function setUp() public {
        vm.warp(1_800_000_000);
        lamp = new KnownKeyLamp(knownArmed());
        inbox = new MockInbox();
        // In production the two live on different chains; here both are local and the relay address is
        // predicted from this contract's nonce, the way a deployment predicts it with CREATE2.
        address predictedRelay = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        mirror = new DavyLampMirror(predictedRelay);
        relay =
            new DavyLampArbitrumRelay(IDavyLampSignal(address(lamp)), IArbitrumInbox(address(inbox)), address(mirror));
        assertEq(address(relay), predictedRelay);
        vm.deal(caller, 10 ether);
    }

    function _trip(uint8 id) internal {
        vm.prank(solver);
        lamp.commit(lamp.commitmentOf(id, knownK(id), solver, SALT));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(id, knownK(id), SALT);
    }

    function _relay() internal returns (uint256 id) {
        vm.prank(caller);
        id = relay.relay{value: 0.01 ether}(0.001 ether, 100_000, 0.1 gwei);
    }

    /// @dev Executes a recorded ticket on the "L2" the way ArbOS does: from the relay's alias.
    function _deliver(uint256 id) internal {
        MockInbox.Ticket memory t = inbox.ticket(id);
        vm.prank(address(uint160(t.from) + OFFSET));
        (bool ok, bytes memory ret) = t.to.call(t.data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function test_aliasIsRelayPlusOffset() public view {
        assertEq(mirror.L1_RELAY(), address(relay));
        assertEq(mirror.L1_RELAY_ALIAS(), address(uint160(address(relay)) + OFFSET));
    }

    function test_aliasWrapsAround() public {
        DavyLampMirror m = new DavyLampMirror(address(type(uint160).max));
        assertEq(m.L1_RELAY_ALIAS(), address(OFFSET - 1));
    }

    function test_relay_ticketParameters() public {
        uint256 id = _relay();
        MockInbox.Ticket memory t = inbox.ticket(id);
        assertEq(t.from, address(relay));
        assertEq(t.to, address(mirror));
        assertEq(t.l2CallValue, 0);
        assertEq(t.maxSubmissionCost, 0.001 ether);
        assertEq(t.excessFeeRefundAddress, caller);
        assertEq(t.callValueRefundAddress, caller);
        assertEq(t.gasLimit, 100_000);
        assertEq(t.maxFeePerGas, 0.1 gwei);
        assertEq(t.value, 0.01 ether);
        assertEq(address(relay).balance, 0);
        assertEq(t.data, abi.encodeCall(DavyLampMirrorBase.update, (0, 0, lamp.lastChange(), uint64(block.timestamp))));
    }

    function test_relay_carriesTrippedLevel() public {
        _trip(1);
        uint256 id = _relay();
        _deliver(id);
        assertEq(mirror.threatLevel(), 2);
        assertEq(mirror.warningLevel(), 0);
        assertEq(mirror.lastChange(), lamp.lastChange());
        assertEq(mirror.observedAt(), block.timestamp);
        assertEq(mirror.receivedAt(), block.timestamp);
    }

    function test_relay_insufficientValueReverts() public {
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(MockInbox.InsufficientValue.selector, 0.011 ether, 0.01 ether));
        relay.relay{value: 0.01 ether}(0.001 ether, 100_000, 100 gwei);
    }

    function test_mirror_constructorRejectsZero() public {
        vm.expectRevert(DavyLampMirrorBase.ZeroAddress.selector);
        new DavyLampMirror(address(0));
    }

    function test_relay_constructorRejectsZero() public {
        vm.expectRevert(DavyLampArbitrumRelay.ZeroAddress.selector);
        new DavyLampArbitrumRelay(IDavyLampSignal(address(0)), IArbitrumInbox(address(inbox)), address(mirror));
        vm.expectRevert(DavyLampArbitrumRelay.ZeroAddress.selector);
        new DavyLampArbitrumRelay(IDavyLampSignal(address(lamp)), IArbitrumInbox(address(0)), address(mirror));
        vm.expectRevert(DavyLampArbitrumRelay.ZeroAddress.selector);
        new DavyLampArbitrumRelay(IDavyLampSignal(address(lamp)), IArbitrumInbox(address(inbox)), address(0));
    }

    function test_update_onlyAlias() public {
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        mirror.update(4, 2, 1, 1);
        // The relay's unaliased address is not enough either: that is what an L2 contract at the same
        // address would look like.
        vm.prank(address(relay));
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        mirror.update(4, 2, 1, 1);
    }

    function testFuzz_update_rejectsOthers(address who) public {
        vm.assume(who != mirror.L1_RELAY_ALIAS());
        vm.prank(who);
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        mirror.update(4, 2, 1, 1);
    }

    function test_outOfOrderDeliveryNeverGoesBack() public {
        uint256 early = _relay();
        vm.warp(block.timestamp + 1 hours);
        _trip(2);
        uint256 late = _relay();

        _deliver(late);
        assertEq(mirror.threatLevel(), 3);
        uint64 observed = mirror.observedAt();
        uint64 changed = mirror.lastChange();

        vm.warp(block.timestamp + 1 hours);
        _deliver(early);
        assertEq(mirror.threatLevel(), 3);
        assertEq(mirror.observedAt(), observed);
        assertEq(mirror.lastChange(), changed);
        // The late-arriving ticket still proves the mirror is being served, so receivedAt moves.
        assertEq(mirror.receivedAt(), block.timestamp);
    }

    function test_duplicateDeliveryIsHarmless() public {
        _trip(0);
        uint256 id = _relay();
        _deliver(id);
        _deliver(id);
        assertEq(mirror.threatLevel(), 1);
    }

    function testFuzz_levelsAreMaxOfDeliveries(uint8[4] memory threats, uint8[4] memory warnings) public {
        address alias_ = mirror.L1_RELAY_ALIAS();
        uint8 maxT;
        uint8 maxW;
        for (uint256 i = 0; i < 4; ++i) {
            vm.prank(alias_);
            mirror.update(threats[i], warnings[i], 0, 0);
            if (threats[i] > maxT) maxT = threats[i];
            if (warnings[i] > maxW) maxW = warnings[i];
            assertEq(mirror.threatLevel(), maxT);
            assertEq(mirror.warningLevel(), maxW);
        }
    }

    function test_isFresh() public {
        assertFalse(mirror.isFresh(type(uint256).max - block.timestamp));
        _deliver(_relay());
        assertTrue(mirror.isFresh(0));
        vm.warp(block.timestamp + 1 days);
        assertTrue(mirror.isFresh(1 days));
        assertFalse(mirror.isFresh(1 days - 1));
    }

    /// Found by Halmos: `observedAt + maxAge` used to overflow and revert for a very large maxAge.
    function test_isFreshNeverReverts() public {
        _deliver(_relay());
        assertTrue(mirror.isFresh(type(uint256).max));
        vm.warp(block.timestamp + 365 days);
        assertTrue(mirror.isFresh(type(uint256).max));
    }

    function test_freshnessUsesL1ObservationNotL2Arrival() public {
        uint256 id = _relay();
        // The ticket sits unredeemed for two days before someone redeems it.
        vm.warp(block.timestamp + 2 days);
        _deliver(id);
        assertEq(mirror.receivedAt(), block.timestamp);
        assertFalse(mirror.isFresh(1 days));
    }

    function test_gas_relayAndUpdate() public {
        _trip(3);
        uint256 g = gasleft();
        uint256 id = _relay();
        emit log_named_uint("relay (mock inbox)", g - gasleft());
        g = gasleft();
        _deliver(id);
        emit log_named_uint("mirror update", g - gasleft());
    }
}

/// @dev Optional check against the real Ethereum Inbox of Robinhood Chain and Arbitrum One. Runs only when
///      ETH_RPC_URL is set; it sends nothing anywhere, it only proves the real Inbox accepts the relay's call.
contract DavyLampRelayForkTest is Test, LampFixtures {
    address constant ROBINHOOD_INBOX = 0x1A07cc4BD17E0118BdB54D70990D2158AbAD7a2D;
    address constant ARBITRUM_ONE_INBOX = 0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f;

    function _check(address inboxAddress) internal {
        string memory rpc = vm.envOr("ETH_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        KnownKeyLamp lamp = new KnownKeyLamp(knownArmed());
        IArbitrumInbox inbox = IArbitrumInbox(inboxAddress);
        DavyLampArbitrumRelay relay =
            new DavyLampArbitrumRelay(IDavyLampSignal(address(lamp)), inbox, makeAddr("mirror"));
        uint256 submission = inbox.calculateRetryableSubmissionFee(relay.payload().length, block.basefee) * 2;
        uint256 gasLimit = 100_000;
        uint256 maxFeePerGas = 1 gwei;
        address caller = makeAddr("caller");
        vm.deal(caller, 1 ether);
        vm.prank(caller);
        uint256 g = gasleft();
        uint256 id = relay.relay{value: submission + gasLimit * maxFeePerGas}(submission, gasLimit, maxFeePerGas);
        emit log_named_uint("relay (real inbox)", g - gasleft());
        emit log_named_uint("submission fee (2x)", submission);
        assertGt(id, 0);
    }

    function test_fork_robinhoodInbox() public {
        _check(ROBINHOOD_INBOX);
    }

    function test_fork_arbitrumOneInbox() public {
        _check(ARBITRUM_ONE_INBOX);
    }
}

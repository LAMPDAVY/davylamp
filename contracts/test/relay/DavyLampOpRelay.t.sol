// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Test, Vm} from "forge-std/Test.sol";
import {DavyLampMirrorBase} from "../../src/mirrors/DavyLampMirrorBase.sol";
import {DavyLampOpMirror} from "../../src/mirrors/DavyLampOpMirror.sol";
import {DavyLampOpRelay} from "../../src/relay/DavyLampOpRelay.sol";
import {ICrossDomainMessenger} from "../../src/relay/ICrossDomainMessenger.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";
import {KnownKeyLamp, LampFixtures} from "../lamp/LampFixtures.sol";

/// @dev Ethereum side: records what the relay sends.
contract MockL1Messenger {
    struct Message {
        address from;
        address target;
        bytes data;
        uint32 minGasLimit;
    }

    Message[] internal _sent;

    function sendMessage(address target, bytes calldata message, uint32 minGasLimit) external payable {
        _sent.push(Message(msg.sender, target, message, minGasLimit));
    }

    function count() external view returns (uint256) {
        return _sent.length;
    }

    function sent(uint256 i) external view returns (Message memory) {
        return _sent[i];
    }
}

/// @dev L2 side, etched at the messenger predeploy: delivers a message the way L2CrossDomainMessenger does,
///      with `xDomainMessageSender` set to the L1 sender for the duration of the call.
contract MockL2Messenger {
    address internal _sender;

    function xDomainMessageSender() external view returns (address) {
        require(_sender != address(0), "not relaying");
        return _sender;
    }

    function deliver(address from, address target, bytes calldata data) external {
        _sender = from;
        (bool ok, bytes memory ret) = target.call(data);
        _sender = address(0);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}

contract DavyLampOpRelayTest is Test, LampFixtures {
    address constant L2_MESSENGER = 0x4200000000000000000000000000000000000007;
    bytes32 constant SALT = keccak256("salt");

    KnownKeyLamp lamp;
    MockL1Messenger l1;
    MockL2Messenger l2;
    DavyLampOpRelay relay;
    DavyLampOpMirror mirror;
    address solver = makeAddr("solver");

    function setUp() public {
        vm.warp(1_800_000_000);
        lamp = new KnownKeyLamp(knownArmed());
        l1 = new MockL1Messenger();
        vm.etch(L2_MESSENGER, address(new MockL2Messenger()).code);
        l2 = MockL2Messenger(L2_MESSENGER);
        address predictedRelay = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        mirror = new DavyLampOpMirror(predictedRelay);
        relay = new DavyLampOpRelay(IDavyLampSignal(address(lamp)), ICrossDomainMessenger(address(l1)), address(mirror));
        assertEq(address(relay), predictedRelay);
    }

    function _trip(uint8 id) internal {
        vm.prank(solver);
        lamp.commit(lamp.commitmentOf(id, knownK(id), solver, SALT));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(id, knownK(id), SALT);
    }

    /// @dev Relays and delivers the message on the "L2", as the OP Stack messengers would.
    function _relayAndDeliver() internal {
        relay.relay();
        MockL1Messenger.Message memory m = l1.sent(l1.count() - 1);
        l2.deliver(m.from, m.target, m.data);
    }

    function test_relay_messageParameters() public {
        relay.relay();
        MockL1Messenger.Message memory m = l1.sent(0);
        assertEq(m.from, address(relay));
        assertEq(m.target, address(mirror));
        assertEq(m.minGasLimit, relay.MIN_GAS_LIMIT());
        assertEq(m.data, abi.encodeCall(DavyLampMirrorBase.update, (0, 0, lamp.lastChange(), uint64(block.timestamp))));
    }

    function test_relay_carriesTrippedLevel() public {
        _trip(1);
        _relayAndDeliver();
        assertEq(mirror.threatLevel(), 2);
        assertEq(mirror.lastChange(), lamp.lastChange());
        assertEq(mirror.observedAt(), block.timestamp);
        assertTrue(mirror.isFresh(1 hours));
    }

    function test_relay_takesNoEth() public {
        (bool ok,) = address(relay).call{value: 1}(abi.encodeCall(DavyLampOpRelay.relay, ()));
        assertFalse(ok);
    }

    function test_constructorsRejectZero() public {
        vm.expectRevert(DavyLampMirrorBase.ZeroAddress.selector);
        new DavyLampOpMirror(address(0));
        vm.expectRevert(DavyLampOpRelay.ZeroAddress.selector);
        new DavyLampOpRelay(IDavyLampSignal(address(0)), ICrossDomainMessenger(address(l1)), address(mirror));
        vm.expectRevert(DavyLampOpRelay.ZeroAddress.selector);
        new DavyLampOpRelay(IDavyLampSignal(address(lamp)), ICrossDomainMessenger(address(0)), address(mirror));
        vm.expectRevert(DavyLampOpRelay.ZeroAddress.selector);
        new DavyLampOpRelay(IDavyLampSignal(address(lamp)), ICrossDomainMessenger(address(l1)), address(0));
    }

    function test_update_onlyMessengerRelayingTheRelay() public {
        bytes memory data = relay.payload();
        // The relay itself, calling directly on L2, is not a delivery.
        vm.prank(address(relay));
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        mirror.update(1, 0, 1, 1);
        // The messenger relaying someone else's message.
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        l2.deliver(makeAddr("other"), address(mirror), data);
        // The messenger calling outside a relay: xDomainMessageSender reverts, so update reverts.
        vm.prank(L2_MESSENGER);
        vm.expectRevert();
        mirror.update(1, 0, 1, 1);
        // The real thing.
        l2.deliver(address(relay), address(mirror), data);
        assertEq(mirror.observedAt(), block.timestamp);
    }

    function testFuzz_update_rejectsOtherSenders(address from) public {
        // Zero is the mock's marker for no message in flight.
        vm.assume(from != address(relay) && from != address(0));
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        l2.deliver(from, address(mirror), abi.encodeCall(DavyLampMirrorBase.update, (4, 2, 9, 9)));
    }

    function testFuzz_update_rejectsOtherCallers(address caller) public {
        vm.assume(caller != L2_MESSENGER);
        vm.prank(caller);
        vm.expectRevert(DavyLampMirrorBase.NotRelay.selector);
        mirror.update(4, 2, 9, 9);
    }

    function test_lateDeliveryNeverGoesBack() public {
        bytes memory old = relay.payload();
        _trip(0);
        vm.warp(block.timestamp + 1 days);
        _relayAndDeliver();
        uint64 observed = mirror.observedAt();
        // The first message, delivered (or replayed) after the second.
        l2.deliver(address(relay), address(mirror), old);
        assertEq(mirror.threatLevel(), 1);
        assertEq(mirror.observedAt(), observed);
    }

    function test_gas_relayAndUpdate() public {
        uint256 g = gasleft();
        relay.relay();
        emit log_named_uint("relay (mock messenger)", g - gasleft());
        MockL1Messenger.Message memory m = l1.sent(0);
        g = gasleft();
        l2.deliver(m.from, m.target, m.data);
        emit log_named_uint("mirror update, first", g - gasleft());
        assertLt(g - gasleft(), relay.MIN_GAS_LIMIT());
    }
}

interface IL2CrossDomainMessengerFull {
    function relayMessage(
        uint256 nonce,
        address sender,
        address target,
        uint256 value,
        uint256 minGasLimit,
        bytes calldata message
    ) external payable;
    function failedMessages(bytes32) external view returns (bool);
}

/// @dev Optional checks against Base's real messengers. They send nothing anywhere. ETH_RPC_URL: the real
///      L1CrossDomainMessenger accepts the relay's message. BASE_RPC_URL: the real L2CrossDomainMessenger
///      delivers it to the mirror, and rejects a message from any other L1 sender.
contract DavyLampOpRelayForkTest is Test, LampFixtures {
    address constant BASE_L1_MESSENGER = 0x866E82a600A1414e583f7F13623F1aC5d58b0Afa;
    address constant L2_MESSENGER = 0x4200000000000000000000000000000000000007;
    uint160 constant OFFSET = uint160(0x1111000000000000000000000000000000001111);

    function _fork(string memory env) internal returns (bool) {
        string memory rpc = vm.envOr(env, string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return false;
        }
        vm.createSelectFork(rpc);
        return true;
    }

    function test_fork_baseL1Messenger() public {
        if (!_fork("ETH_RPC_URL")) return;
        KnownKeyLamp lamp = new KnownKeyLamp(knownArmed());
        address mirror = makeAddr("mirror");
        DavyLampOpRelay relay =
            new DavyLampOpRelay(IDavyLampSignal(address(lamp)), ICrossDomainMessenger(BASE_L1_MESSENGER), mirror);
        vm.recordLogs();
        uint256 g = gasleft();
        relay.relay();
        emit log_named_uint("relay (real Base messenger)", g - gasleft());
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sentMessage = keccak256("SentMessage(address,address,bytes,uint256,uint256)");
        bool found;
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == BASE_L1_MESSENGER && logs[i].topics[0] == sentMessage) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), mirror);
                (address sender, bytes memory message,, uint256 gasLimit) =
                    abi.decode(logs[i].data, (address, bytes, uint256, uint256));
                assertEq(sender, address(relay));
                assertEq(message, relay.payload());
                assertEq(gasLimit, relay.MIN_GAS_LIMIT());
                found = true;
            }
        }
        assertTrue(found, "SentMessage not emitted");
    }

    function test_fork_baseL2MessengerDelivers() public {
        if (!_fork("BASE_RPC_URL")) return;
        address l1Relay = makeAddr("l1Relay");
        DavyLampOpMirror mirror = new DavyLampOpMirror(l1Relay);
        bytes memory message = abi.encodeCall(DavyLampMirrorBase.update, (1, 0, 100, uint64(block.timestamp)));
        address aliasedL1Messenger = address(uint160(BASE_L1_MESSENGER) + OFFSET);
        uint256 nonce = (uint256(1) << 240) | uint256(uint64(uint256(keccak256("davy fork test"))));
        IL2CrossDomainMessengerFull l2 = IL2CrossDomainMessengerFull(L2_MESSENGER);

        // From another L1 sender: the messenger catches the revert and records the message as failed.
        vm.prank(aliasedL1Messenger);
        l2.relayMessage(nonce, makeAddr("impostor"), address(mirror), 0, 200_000, message);
        assertEq(mirror.threatLevel(), 0);

        vm.prank(aliasedL1Messenger);
        uint256 g = gasleft();
        l2.relayMessage(nonce + 1, l1Relay, address(mirror), 0, 200_000, message);
        emit log_named_uint("delivery through the real L2 messenger", g - gasleft());
        assertEq(mirror.threatLevel(), 1);
        assertEq(mirror.observedAt(), block.timestamp);
    }
}

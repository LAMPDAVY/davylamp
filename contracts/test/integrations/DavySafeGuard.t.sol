// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {DavyGuard} from "../../src/guard/DavyGuard.sol";
import {DavySafeGuard} from "../../src/integrations/safe/DavySafeGuard.sol";
import {
    IDelayModifier,
    IERC165,
    ISafeTransactionGuard,
    Operation
} from "../../src/integrations/safe/ISafeInterfaces.sol";
import {DavyLampMirror} from "../../src/mirrors/DavyLampMirror.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";
import {KnownKeyLamp, LampFixtures} from "../lamp/LampFixtures.sol";
import {ISafe, SafeFixtures, TestDelay} from "./SafeFixtures.sol";

abstract contract DavySafeGuardBase is SafeFixtures, LampFixtures {
    uint256 constant COOLDOWN = 2 days;
    bytes32 constant SALT = keccak256("salt");

    ISafe safe;
    TestDelay delay;
    DavySafeGuard guard;
    KnownKeyLamp lamp;
    address payee = makeAddr("payee");
    address solver = makeAddr("solver");

    function _deploySafe() internal virtual returns (ISafe);

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        lamp = new KnownKeyLamp(knownArmed());
        safe = _deploySafe();
        vm.deal(address(safe), 10 ether);
        delay = new TestDelay(address(safe), COOLDOWN);
        guard = new DavySafeGuard(
            IDavyLampSignal(address(lamp)), 0, address(safe), IDelayModifier(address(delay)), 1 days, 1
        );
        _self(safe, abi.encodeCall(ISafe.enableModule, (address(delay))));
        _self(safe, abi.encodeCall(ISafe.setGuard, (address(guard))));
    }

    function _trip(uint8 id) internal {
        vm.prank(solver);
        lamp.commit(lamp.commitmentOf(id, knownK(id), solver, SALT));
        vm.roll(vm.getBlockNumber() + 1);
        vm.prank(solver);
        lamp.reveal(id, knownK(id), SALT);
    }

    function _queue(address to, uint256 value, bytes memory data) internal {
        _exec(
            safe,
            address(delay),
            0,
            abi.encodeCall(IDelayModifier.execTransactionFromModule, (to, value, data, Operation.Call)),
            Operation.Call
        );
    }

    function test_interfaceIdMatchesSafe() public view {
        assertEq(type(ISafeTransactionGuard).interfaceId, bytes4(0xe6d7a83a));
        assertTrue(guard.supportsInterface(0xe6d7a83a));
        assertTrue(guard.supportsInterface(type(IERC165).interfaceId));
        assertFalse(guard.supportsInterface(0xffffffff));
    }

    function test_belowThreat_safeWorksAsBefore() public {
        assertFalse(guard.timelockRequired());
        _exec(safe, payee, 1 ether, "", Operation.Call);
        assertEq(payee.balance, 1 ether);
    }

    function test_atThreat_directTransferBlocked() public {
        _trip(0);
        assertTrue(guard.timelockRequired());
        bytes memory sigs = _sign(safe, payee, 1 ether, "", Operation.Call);
        vm.expectRevert(DavySafeGuard.OnlyQueueIntoDelay.selector);
        safe.execTransaction(payee, 1 ether, "", Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function test_atThreat_cannotRemoveGuardOrChangeOwnersDirectly() public {
        _trip(0);
        bytes[3] memory calls = [
            abi.encodeCall(ISafe.setGuard, (address(0))),
            abi.encodeCall(ISafe.addOwnerWithThreshold, (makeAddr("attacker"), 1)),
            abi.encodeCall(ISafe.disableModule, (address(0x1), address(delay)))
        ];
        for (uint256 i = 0; i < calls.length; ++i) {
            bytes memory sigs = _sign(safe, address(safe), 0, calls[i], Operation.Call);
            vm.expectRevert(DavySafeGuard.OnlyQueueIntoDelay.selector);
            safe.execTransaction(address(safe), 0, calls[i], Operation.Call, 0, 0, 0, address(0), payable(0), sigs);
        }
    }

    function test_atThreat_delegatecallToDelayBlocked() public {
        _trip(0);
        bytes memory data =
            abi.encodeCall(IDelayModifier.execTransactionFromModule, (payee, 1 ether, "", Operation.Call));
        bytes memory sigs = _sign(safe, address(delay), 0, data, Operation.DelegateCall);
        vm.expectRevert(DavySafeGuard.OnlyQueueIntoDelay.selector);
        safe.execTransaction(address(delay), 0, data, Operation.DelegateCall, 0, 0, 0, address(0), payable(0), sigs);
    }

    function test_atThreat_otherDelayFunctionsBlocked() public {
        _trip(0);
        bytes memory data = abi.encodeCall(TestDelay.setTxCooldown, (0));
        bytes memory sigs = _sign(safe, address(delay), 0, data, Operation.Call);
        vm.expectRevert(DavySafeGuard.OnlyQueueIntoDelay.selector);
        safe.execTransaction(address(delay), 0, data, Operation.Call, 0, 0, 0, address(0), payable(0), sigs);
    }

    function test_atThreat_queuedTransferRunsOnlyAfterCooldown() public {
        _trip(1);
        _queue(payee, 1 ether, "");
        vm.expectRevert("cooldown");
        delay.executeNextTx();
        vm.warp(block.timestamp + COOLDOWN);
        delay.executeNextTx();
        assertEq(payee.balance, 1 ether);
    }

    function test_atThreat_forgedTransactionCanBeCancelledDuringCooldown() public {
        _trip(0);
        _queue(payee, 5 ether, "");
        // Whoever the Safe trusts during the cooldown (here, simulated through the Delay's owner, the Safe, via
        // a module) skips the queued entry.
        vm.prank(address(delay));
        safe.execTransactionFromModule(address(delay), 0, abi.encodeCall(TestDelay.setTxNonce, (1)), Operation.Call);
        vm.warp(block.timestamp + COOLDOWN);
        vm.expectRevert();
        delay.executeNextTx();
        assertEq(payee.balance, 0);
    }

    function test_atThreat_guardCanBeRemovedOnlyThroughTheDelay() public {
        _trip(0);
        _queue(address(safe), 0, abi.encodeCall(ISafe.setGuard, (address(0))));
        vm.warp(block.timestamp + COOLDOWN);
        delay.executeNextTx();
        // With the guard gone, owners sign directly again.
        _exec(safe, payee, 1 ether, "", Operation.Call);
        assertEq(payee.balance, 1 ether);
    }

    function test_atThreat_delayNotEnabledFailsClosed() public {
        _trip(0);
        vm.prank(address(delay));
        safe.execTransactionFromModule(
            address(safe), 0, abi.encodeCall(ISafe.disableModule, (address(0x1), address(delay))), Operation.Call
        );
        bytes memory data =
            abi.encodeCall(IDelayModifier.execTransactionFromModule, (payee, 1 ether, "", Operation.Call));
        bytes memory sigs = _sign(safe, address(delay), 0, data, Operation.Call);
        vm.expectRevert(DavySafeGuard.DelayNotEnabled.selector);
        safe.execTransaction(address(delay), 0, data, Operation.Call, 0, 0, 0, address(0), payable(0), sigs);
    }

    function test_atThreat_shortCooldownFailsClosed() public {
        _trip(0);
        vm.prank(address(safe));
        delay.setTxCooldown(1 hours);
        bytes memory data =
            abi.encodeCall(IDelayModifier.execTransactionFromModule, (payee, 1 ether, "", Operation.Call));
        bytes memory sigs = _sign(safe, address(delay), 0, data, Operation.Call);
        vm.expectRevert(abi.encodeWithSelector(DavySafeGuard.CooldownTooShort.selector, 1 hours, 1 days));
        safe.execTransaction(address(delay), 0, data, Operation.Call, 0, 0, 0, address(0), payable(0), sigs);
    }

    function test_onlyItsOwnSafe() public {
        vm.expectRevert(abi.encodeWithSelector(DavySafeGuard.NotTheSafe.selector, address(this)));
        guard.checkTransaction(payee, 0, "", Operation.Call, 0, 0, 0, address(0), payable(0), "", address(0));
    }

    function test_badConfigRejected() public {
        IDavyLampSignal s = IDavyLampSignal(address(lamp));
        IDelayModifier d = IDelayModifier(address(delay));
        vm.expectRevert(DavySafeGuard.BadConfig.selector);
        new DavySafeGuard(s, 0, address(0), d, 1 days, 1);
        vm.expectRevert(DavySafeGuard.BadConfig.selector);
        new DavySafeGuard(s, 0, address(safe), IDelayModifier(address(0)), 1 days, 1);
        vm.expectRevert(DavySafeGuard.BadConfig.selector);
        new DavySafeGuard(s, 0, address(safe), d, 0, 1);
        vm.expectRevert(DavySafeGuard.BadConfig.selector);
        new DavySafeGuard(s, 0, address(safe), d, 1 days, 0);
        vm.expectRevert(DavyGuard.DavyZeroSignal.selector);
        new DavySafeGuard(IDavyLampSignal(address(0)), 0, address(safe), d, 1 days, 1);
    }

    function test_gas_checkTransaction() public {
        vm.prank(address(safe));
        uint256 g = gasleft();
        guard.checkTransaction(payee, 1 ether, "", Operation.Call, 0, 0, 0, address(0), payable(0), "", address(0));
        emit log_named_uint("guard check, below threat", g - gasleft());
        _trip(0);
        bytes memory data =
            abi.encodeCall(IDelayModifier.execTransactionFromModule, (payee, 1 ether, "", Operation.Call));
        vm.prank(address(safe));
        g = gasleft();
        guard.checkTransaction(address(delay), 0, data, Operation.Call, 0, 0, 0, address(0), payable(0), "", address(0));
        emit log_named_uint("guard check, at threat, queue allowed", g - gasleft());
    }
}

/// @dev Safe v1.4.1 compiled from source.
contract DavySafeGuardTest is DavySafeGuardBase {
    function _deploySafe() internal override returns (ISafe) {
        return _createSafe(deployCode("Safe.sol:Safe"), deployCode("SafeProxyFactory.sol:SafeProxyFactory"));
    }
}

/// @dev The same Safe on an L2 behind a mirror: a stale mirror forces the timelock.
contract DavySafeGuardMirrorTest is SafeFixtures {
    uint160 constant OFFSET = uint160(0x1111000000000000000000000000000000001111);

    function test_staleMirrorForcesTimelockAndFreshMirrorReleasesIt() public {
        vm.warp(1_800_000_000);
        address relay = makeAddr("relay");
        DavyLampMirror mirror = new DavyLampMirror(relay);
        ISafe safe = _createSafe(deployCode("Safe.sol:Safe"), deployCode("SafeProxyFactory.sol:SafeProxyFactory"));
        vm.deal(address(safe), 10 ether);
        TestDelay delay = new TestDelay(address(safe), 2 days);
        DavySafeGuard guard = new DavySafeGuard(
            IDavyLampSignal(address(mirror)), 14 days, address(safe), IDelayModifier(address(delay)), 1 days, 1
        );
        _self(safe, abi.encodeCall(ISafe.enableModule, (address(delay))));
        _self(safe, abi.encodeCall(ISafe.setGuard, (address(guard))));

        // Never relayed: stale.
        assertTrue(guard.timelockRequired());
        bytes memory sigs = _sign(safe, address(1), 1 ether, "", Operation.Call);
        vm.expectRevert(DavySafeGuard.OnlyQueueIntoDelay.selector);
        safe.execTransaction(address(1), 1 ether, "", Operation.Call, 0, 0, 0, address(0), payable(0), sigs);

        vm.prank(address(uint160(relay) + OFFSET));
        mirror.update(0, 0, uint64(block.timestamp), uint64(block.timestamp));
        assertFalse(guard.timelockRequired());
        _exec(safe, address(1), 1 ether, "", Operation.Call);

        vm.warp(block.timestamp + 15 days);
        assertTrue(guard.timelockRequired());
    }
}

/// @dev Optional: the canonical Safe v1.4.1 deployment on Ethereum. Runs only with ETH_RPC_URL set.
contract DavySafeGuardForkTest is DavySafeGuardBase {
    address constant SINGLETON = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address constant FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;

    function setUp() public override {
        string memory rpc = vm.envOr("ETH_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        super.setUp();
    }

    function _deploySafe() internal override returns (ISafe) {
        require(SINGLETON.code.length > 0 && FACTORY.code.length > 0, "canonical Safe missing");
        return _createSafe(SINGLETON, FACTORY);
    }
}

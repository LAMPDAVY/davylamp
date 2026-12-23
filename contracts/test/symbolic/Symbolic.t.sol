// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

// Symbolic tests for Halmos (`check_` functions; `forge test` skips them). Every argument is symbolic, so a
// passing check holds for all inputs, not for a sample. Run: halmos --match-contract Symbolic
// Properties: the mirror accepts only its relay and only ever moves forward, its freshness rule, the guard's
// two modifiers, the Safe guard's allow rule, and the relay's ticket.

import {Test} from "forge-std/Test.sol";
import {DavyLampMirror} from "../../src/mirrors/DavyLampMirror.sol";
import {DavyLampMirrorBase} from "../../src/mirrors/DavyLampMirrorBase.sol";
import {DavyLampOpMirror} from "../../src/mirrors/DavyLampOpMirror.sol";
import {DavyGuard} from "../../src/guard/DavyGuard.sol";
import {IDavyLamp} from "../../src/interfaces/IDavyLamp.sol";
import {DavyLevels} from "../../src/lib/DavyLevels.sol";
import {IDavyLampSignal} from "../../src/interfaces/IDavyLampSignal.sol";
import {DavySafeGuard} from "../../src/integrations/safe/DavySafeGuard.sol";
import {IDelayModifier, Operation} from "../../src/integrations/safe/ISafeInterfaces.sol";
import {DavyLampArbitrumRelay} from "../../src/relay/DavyLampArbitrumRelay.sol";
import {IArbitrumInbox} from "../../src/relay/IArbitrumInbox.sol";
import {MockInbox} from "../relay/MockInbox.sol";

/// @dev A signal and mirror whose every reading the test sets.
contract SymSignal {
    uint8 public threatLevel;
    uint8 public warningLevel;
    uint64 public lastChange;
    bool internal fresh;

    function set(uint8 t, uint8 w, uint64 c, bool f) external {
        threatLevel = t;
        warningLevel = w;
        lastChange = c;
        fresh = f;
    }

    function isFresh(uint256) external view returns (bool) {
        return fresh;
    }
}

contract GuardHarness is DavyGuard {
    constructor(IDavyLampSignal signal, uint256 maxAge) DavyGuard(signal, maxAge) {}

    function below(uint8 limit) external view whenThreatBelow(limit) returns (bool) {
        return true;
    }

    function atLeast(uint8 level) external view whenThreatAtLeast(level) returns (bool) {
        return true;
    }

    function soft(uint8 limit) external view returns (bool) {
        return _threatBelow(limit);
    }
}

contract SymSafe {
    bool public enabled;

    function setEnabled(bool e) external {
        enabled = e;
    }

    function isModuleEnabled(address) external view returns (bool) {
        return enabled;
    }
}

contract SymDelay {
    uint256 public txCooldown;

    function setCooldown(uint256 c) external {
        txCooldown = c;
    }
}

contract MirrorSymbolicTest is Test {
    address internal constant RELAY = address(0xBEEF);
    DavyLampMirror internal mirror;
    address internal alias_;

    function setUp() public {
        mirror = new DavyLampMirror(RELAY);
        alias_ = mirror.L1_RELAY_ALIAS();
    }

    function _update(uint8 t, uint8 w, uint64 c, uint64 o) internal {
        vm.prank(alias_);
        mirror.update(t, w, c, o);
    }

    /// Nobody but the relay's alias can write, whatever they send.
    function check_onlyRelayAlias(address caller, uint8 t, uint8 w, uint64 c, uint64 o) public {
        vm.assume(caller != alias_);
        vm.prank(caller);
        (bool ok,) = address(mirror).call(abi.encodeCall(DavyLampMirrorBase.update, (t, w, c, o)));
        assert(!ok);
        assert(mirror.threatLevel() == 0 && mirror.observedAt() == 0);
    }

    /// Two deliveries in any order leave every field at the larger value: a late or repeated ticket can never
    /// lower a level or make the mirror look fresher than it is.
    function check_fieldsAreMaxima(uint8 t1, uint8 w1, uint64 c1, uint64 o1, uint8 t2, uint8 w2, uint64 c2, uint64 o2)
        public
    {
        _update(t1, w1, c1, o1);
        _update(t2, w2, c2, o2);
        assert(mirror.threatLevel() == (t1 > t2 ? t1 : t2));
        assert(mirror.warningLevel() == (w1 > w2 ? w1 : w2));
        assert(mirror.lastChange() == (c1 > c2 ? c1 : c2));
        assert(mirror.observedAt() == (o1 > o2 ? o1 : o2));
    }

    /// isFresh never reverts and means: observed at least once, and no more than maxAge seconds ago.
    function check_isFresh(uint64 observed, uint256 maxAge, uint256 now_) public {
        _update(0, 0, 0, observed);
        vm.warp(now_);
        bool expected = observed != 0 && (now_ <= observed || now_ - observed <= maxAge);
        try mirror.isFresh(maxAge) returns (bool fresh) {
            assert(fresh == expected);
        } catch {
            assert(false);
        }
    }
}

/// @dev Stands in for the L2 messenger predeploy: reports whatever sender the test sets.
contract SymL2Messenger {
    address public xDomainMessageSender;

    function setSender(address s) external {
        xDomainMessageSender = s;
    }
}

contract OpMirrorSymbolicTest is Test {
    address internal constant RELAY = address(0xBEEF);
    address internal constant L2_MESSENGER = 0x4200000000000000000000000000000000000007;

    /// The OP Stack mirror accepts a delivery exactly when the caller is the messenger predeploy and the
    /// messenger reports the L1 relay as the message's sender.
    function check_opOnlyMessengerRelayingTheRelay(address caller, address sender, uint8 t, uint8 w, uint64 c, uint64 o)
        public
    {
        DavyLampOpMirror mirror = new DavyLampOpMirror(RELAY);
        vm.etch(L2_MESSENGER, address(new SymL2Messenger()).code);
        SymL2Messenger(L2_MESSENGER).setSender(sender);
        vm.prank(caller);
        (bool ok,) = address(mirror).call(abi.encodeCall(DavyLampMirrorBase.update, (t, w, c, o)));
        assert(ok == (caller == L2_MESSENGER && sender == RELAY));
    }
}

contract LevelsSymbolicTest is Test {
    /// The lamp's level rule, the function `_raise` calls: for every current pair of levels, tier and rung level,
    /// the levels never fall, an armed rung never moves warningLevel and a warning rung never moves threatLevel,
    /// the moved level becomes the larger of the two, and `changed` says exactly whether something rose.
    function check_levelsRule(uint8 threatNow, uint8 warningNow, bool armed, uint8 level) public pure {
        IDavyLamp.Tier tier = armed ? IDavyLamp.Tier.Armed : IDavyLamp.Tier.Warning;
        (uint8 t, uint8 w, bool changed) = DavyLevels.next(threatNow, warningNow, tier, level);
        assert(t >= threatNow && w >= warningNow);
        if (armed) {
            assert(w == warningNow);
            assert(t == (level > threatNow ? level : threatNow));
        } else {
            assert(t == threatNow);
            assert(w == (level > warningNow ? level : warningNow));
        }
        assert(changed == (t != threatNow || w != warningNow));
    }
}

contract GuardSymbolicTest is Test {
    /// whenThreatBelow passes exactly when the signal is fresh (or freshness is off) and below the limit, and
    /// the non-reverting form agrees.
    function check_whenThreatBelow(uint8 threat, bool fresh, uint8 limit, bool onL2, uint256 maxAge) public {
        vm.assume(!onL2 || maxAge != 0);
        SymSignal s = new SymSignal();
        s.set(threat, 0, 0, fresh);
        GuardHarness g = new GuardHarness(IDavyLampSignal(address(s)), onL2 ? maxAge : 0);
        bool expected = (!onL2 || fresh) && threat < limit;
        (bool ok,) = address(g).staticcall(abi.encodeCall(GuardHarness.below, (limit)));
        assert(ok == expected);
        assert(g.soft(limit) == expected);
    }

    /// whenThreatAtLeast ignores freshness: a level, once reached, stays reached.
    function check_whenThreatAtLeast(uint8 threat, bool fresh, uint8 level, uint256 maxAge) public {
        SymSignal s = new SymSignal();
        s.set(threat, 0, 0, fresh);
        GuardHarness g = new GuardHarness(IDavyLampSignal(address(s)), maxAge);
        (bool ok,) = address(g).staticcall(abi.encodeCall(GuardHarness.atLeast, (level)));
        assert(ok == (threat >= level));
    }

    /// Only the warning level moving never changes the guard's answer.
    function check_warningLevelIgnored(uint8 threat, uint8 w1, uint8 w2, uint8 limit) public {
        SymSignal s = new SymSignal();
        GuardHarness g = new GuardHarness(IDavyLampSignal(address(s)), 0);
        s.set(threat, w1, 0, true);
        bool a = g.soft(limit);
        s.set(threat, w2, 0, true);
        assert(g.soft(limit) == a);
    }
}

contract SafeGuardSymbolicTest is Test {
    uint256 internal constant MIN_COOLDOWN = 2 days;
    uint8 internal constant LIMIT = 1;

    /// The Safe guard lets a transaction through exactly when it comes from its Safe and either the threat is
    /// below the limit with a fresh signal, or the transaction only queues into an enabled Delay module whose
    /// cooldown is long enough. Everything else reverts, for every target, value, calldata and operation.
    function check_safeGuardAllowRule(
        address caller,
        address to,
        uint256 value,
        bytes calldata data,
        uint8 op,
        uint8 threat,
        bool fresh,
        bool onL2,
        bool enabled,
        uint256 cooldown
    ) public {
        vm.assume(op <= uint8(type(Operation).max));
        SymSignal s = new SymSignal();
        s.set(threat, 0, 0, fresh);
        SymSafe safe = new SymSafe();
        safe.setEnabled(enabled);
        SymDelay delay = new SymDelay();
        delay.setCooldown(cooldown);
        DavySafeGuard guard = new DavySafeGuard(
            IDavyLampSignal(address(s)),
            onL2 ? 14 days : 0,
            address(safe),
            IDelayModifier(address(delay)),
            MIN_COOLDOWN,
            LIMIT
        );

        bool calm = (!onL2 || fresh) && threat < LIMIT;
        bool queues = to == address(delay) && value == 0 && op == uint8(Operation.Call) && data.length >= 4
            && bytes4(data[:4]) == IDelayModifier.execTransactionFromModule.selector;
        bool expected = caller == address(safe) && (calm || (queues && enabled && cooldown >= MIN_COOLDOWN));

        vm.prank(caller);
        (bool ok,) = address(guard)
            .call(
                abi.encodeCall(
                    DavySafeGuard.checkTransaction,
                    (to, value, data, Operation(op), 0, 0, 0, address(0), payable(address(0)), "", address(0))
                )
            );
        assert(ok == expected);
    }
}

contract RelaySymbolicTest is Test {
    /// A ticket, whoever sends it and whatever fees they choose, goes to the mirror, refunds the caller and
    /// carries exactly the lamp's current levels and the current time.
    function check_ticketCarriesLampState(
        address caller,
        uint8 t,
        uint8 w,
        uint64 c,
        uint64 now_,
        uint256 sub,
        uint256 gasLimit,
        uint256 fee,
        uint256 value
    ) public {
        vm.assume(caller != address(0));
        SymSignal s = new SymSignal();
        s.set(t, w, c, true);
        MockInbox inbox = new MockInbox();
        address mirror = address(0xA11);
        DavyLampArbitrumRelay relay =
            new DavyLampArbitrumRelay(IDavyLampSignal(address(s)), IArbitrumInbox(address(inbox)), mirror);
        vm.warp(now_);
        vm.deal(caller, value);
        vm.prank(caller);
        (bool ok,) =
            address(relay).call{value: value}(abi.encodeCall(DavyLampArbitrumRelay.relay, (sub, gasLimit, fee)));
        vm.assume(ok);
        MockInbox.Ticket memory k = inbox.ticket(1);
        assert(k.from == address(relay) && k.to == mirror && k.l2CallValue == 0);
        assert(k.excessFeeRefundAddress == caller && k.callValueRefundAddress == caller);
        assert(k.value == value && k.maxSubmissionCost == sub && k.gasLimit == gasLimit && k.maxFeePerGas == fee);
        assert(keccak256(k.data) == keccak256(abi.encodeCall(DavyLampMirrorBase.update, (t, w, c, now_))));
    }
}

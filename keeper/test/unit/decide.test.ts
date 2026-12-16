import { describe, expect, test } from "bun:test";
import { defaultPolicy } from "../../src/config";
import { behind, decide, fees, type LampState, type MirrorState, type RecentRelay } from "../../src/decide";

const now = 1_800_000_000n;
const lamp: LampState = { threat: 0, warning: 1, lastChange: now - 100_000n };
const synced: MirrorState = { ...lamp, observedAt: now - 3600n, receivedAt: now - 3500n };
const relayed = (over: Partial<RecentRelay> = {}): RecentRelay => ({
  ...lamp,
  timestamp: now - 600n,
  txHash: "0xabc",
  ...over,
});

describe("behind", () => {
  test("any newer field on Ethereum", () => {
    expect(behind(lamp, lamp)).toBe(false);
    expect(behind({ ...lamp, threat: 1 }, lamp)).toBe(true);
    expect(behind({ ...lamp, warning: 2 }, lamp)).toBe(true);
    expect(behind({ ...lamp, lastChange: lamp.lastChange + 1n }, lamp)).toBe(true);
  });
  test("a mirror ahead is not behind", () => {
    expect(behind(lamp, { ...lamp, threat: 3 })).toBe(false);
  });
});

describe("decide", () => {
  test("in sync and fresh: nothing to do", () => {
    expect(decide(lamp, synced, null, now, defaultPolicy)).toEqual({ relay: false, why: "in-sync" });
  });

  test("a level change relays", () => {
    const tripped = { ...lamp, threat: 1, lastChange: now - 60n };
    expect(decide(tripped, synced, null, now, defaultPolicy)).toEqual({ relay: true, reason: "change" });
  });

  test("a relay on its way that carries the change is not repeated", () => {
    const tripped = { ...lamp, threat: 1, lastChange: now - 60n };
    const d = decide(tripped, synced, relayed({ threat: 1, lastChange: now - 60n }), now, defaultPolicy);
    expect(d.relay).toBe(false);
    if (!d.relay) expect(d.why).toBe("pending");
  });

  test("a recent relay of an older state does not block the change", () => {
    const tripped = { ...lamp, threat: 1, lastChange: now - 60n };
    expect(decide(tripped, synced, relayed(), now, defaultPolicy)).toEqual({ relay: true, reason: "change" });
  });

  test("a relay older than the pending window that never landed is retried", () => {
    const tripped = { ...lamp, threat: 1, lastChange: now - 7200n };
    const old = relayed({ threat: 1, lastChange: now - 7200n, timestamp: now - BigInt(defaultPolicy.pendingSeconds) });
    expect(decide(tripped, synced, old, now, defaultPolicy)).toEqual({ relay: true, reason: "change" });
  });

  test("heartbeat when the last observation is a week old", () => {
    const stale = { ...synced, observedAt: now - BigInt(defaultPolicy.heartbeatSeconds) };
    expect(decide(lamp, stale, null, now, defaultPolicy)).toEqual({ relay: true, reason: "heartbeat" });
    const almost = { ...synced, observedAt: now - BigInt(defaultPolicy.heartbeatSeconds) + 1n };
    expect(decide(lamp, almost, null, now, defaultPolicy).relay).toBe(false);
  });

  test("a mirror that was never updated is stale", () => {
    const empty: MirrorState = { threat: 0, warning: 0, lastChange: 0n, observedAt: 0n, receivedAt: 0n };
    expect(decide({ threat: 0, warning: 0, lastChange: 0n }, empty, null, now, defaultPolicy)).toEqual({
      relay: true,
      reason: "heartbeat",
    });
  });

  test("manual relays a synced mirror but not one with a relay on its way", () => {
    expect(decide(lamp, synced, null, now, defaultPolicy, true)).toEqual({ relay: true, reason: "manual" });
    expect(decide(lamp, synced, relayed(), now, defaultPolicy, true).relay).toBe(false);
  });
});

describe("fees", () => {
  test("applies margins and sums the ticket value the Inbox checks", () => {
    const f = fees(1000n, 70_001n, 10_000_000n, defaultPolicy);
    expect(f.maxSubmissionCost).toBe(3000n);
    expect(f.gasLimit).toBe(105_002n); // 150 percent, rounded up
    expect(f.maxFeePerGas).toBe(30_000_000n);
    expect(f.value).toBe(3000n + 105_002n * 30_000_000n);
  });
});

import type { Policy } from "./config";

export interface LampState {
  threat: number;
  warning: number;
  lastChange: bigint;
}

export interface MirrorState extends LampState {
  observedAt: bigint;
  receivedAt: bigint;
}

/** A Relayed event from the relay contract, with its L1 block time. */
export interface RecentRelay {
  threat: number;
  warning: number;
  lastChange: bigint;
  timestamp: bigint;
  txHash: string;
}

export type Reason = "change" | "heartbeat" | "manual";

export type Decision =
  | { relay: true; reason: Reason }
  | { relay: false; why: "in-sync" | "pending"; pending?: RecentRelay };

/** Whether the mirror is behind the lamp: any level or the change time is newer on Ethereum. */
export function behind(lamp: LampState, mirror: LampState): boolean {
  return lamp.threat > mirror.threat || lamp.warning > mirror.warning || lamp.lastChange > mirror.lastChange;
}

/**
 * Decides whether to relay to one mirror. A relay sent in the last `pendingSeconds` that already carries
 * the lamp's current state is still on its way (retryable tickets take minutes), so the keeper waits
 * instead of paying twice. Once that window passes, a mirror that is still behind gets a new ticket.
 */
export function decide(
  lamp: LampState,
  mirror: MirrorState,
  recent: RecentRelay | null,
  now: bigint,
  policy: Pick<Policy, "heartbeatSeconds" | "pendingSeconds">,
  manual = false,
): Decision {
  const pending =
    recent !== null &&
    now - recent.timestamp < BigInt(policy.pendingSeconds) &&
    !behind(lamp, recent);
  const isBehind = behind(lamp, mirror);
  const stale = now - mirror.observedAt >= BigInt(policy.heartbeatSeconds);

  if (!isBehind && !stale && !manual) return { relay: false, why: "in-sync" };
  if (pending) return { relay: false, why: "pending", pending: recent ?? undefined };
  if (isBehind) return { relay: true, reason: "change" };
  return { relay: true, reason: manual ? "manual" : "heartbeat" };
}

export interface Fees {
  maxSubmissionCost: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  value: bigint;
  /** OP Stack only: Ethereum gas of the relay call, which buys the L2 gas; nothing is sent as value. */
  l1Gas?: bigint;
}

/** Applies the policy's margins to current fees. The Inbox refunds whatever the ticket does not use. */
export function fees(
  quotedSubmissionCost: bigint,
  estimatedGas: bigint,
  l2GasPrice: bigint,
  policy: Pick<Policy, "submissionFeeMultiplier" | "gasLimitPercent" | "maxFeePerGasMultiplier">,
): Fees {
  const maxSubmissionCost = quotedSubmissionCost * policy.submissionFeeMultiplier;
  const gasLimit = (estimatedGas * policy.gasLimitPercent + 99n) / 100n;
  const maxFeePerGas = l2GasPrice * policy.maxFeePerGasMultiplier;
  return { maxSubmissionCost, gasLimit, maxFeePerGas, value: maxSubmissionCost + gasLimit * maxFeePerGas };
}

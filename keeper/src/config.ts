import { getAddress, isAddress, type Address } from "viem";

/** One L2 the lamp is mirrored to. */
export interface Target {
  name: string;
  chainId: number;
  /** Rollup family: Arbitrum Nitro (retryable tickets through the Inbox) or OP Stack (CrossDomainMessenger). */
  kind: "arbitrum" | "op";
  /** Arbitrum: the chain's Delayed Inbox on Ethereum. */
  inbox?: Address;
  /** OP Stack: the chain's L1CrossDomainMessenger on Ethereum. */
  messenger?: Address;
  /** DavyLampArbitrumRelay or DavyLampOpRelay on Ethereum. */
  relay: Address;
  /** DavyLampMirror or DavyLampOpMirror on the L2. */
  mirror: Address;
  /** Name of the environment variable that holds the L2's RPC URL. */
  rpcEnv: string;
  /** Block explorer for transactions on the L2, for messages. */
  explorer?: string;
}

export interface Deployment {
  network: string;
  l1ChainId: number;
  lamp: Address | null;
  l1Explorer?: string;
  targets: Target[];
}

export interface Policy {
  /** Relay at least this often even when nothing changed, so mirrors stay fresh. */
  heartbeatSeconds: number;
  /** A relay younger than this is still on its way; do not send another. */
  pendingSeconds: number;
  /** A copy not updated for this long is stale: heartbeats are not landing, so integrators' isFresh fails. */
  staleSeconds: number;
  /** Alert when the keeper wallet holds less than this (wei). */
  lowBalanceWei: bigint;
  /** Multipliers applied to the current fees; the excess is refunded on L2. */
  submissionFeeMultiplier: bigint;
  gasLimitPercent: bigint;
  maxFeePerGasMultiplier: bigint;
}

export const defaultPolicy: Policy = {
  heartbeatSeconds: 7 * 24 * 3600,
  pendingSeconds: 45 * 60,
  staleSeconds: 8 * 24 * 3600, // the weekly heartbeat plus a day
  lowBalanceWei: 5_000_000_000_000_000n, // 0.005 ETH
  submissionFeeMultiplier: 3n,
  gasLimitPercent: 150n,
  maxFeePerGasMultiplier: 3n,
};

function addr(value: unknown, field: string): Address {
  if (typeof value !== "string" || !isAddress(value)) throw new Error(`deployment: ${field} is not an address`);
  return getAddress(value);
}

/** Validates a deployment file. Throws with the offending field. */
export function parseDeployment(raw: unknown): Deployment {
  if (typeof raw !== "object" || raw === null) throw new Error("deployment: not an object");
  const d = raw as Record<string, unknown>;
  if (typeof d.network !== "string") throw new Error("deployment: network missing");
  if (typeof d.l1ChainId !== "number") throw new Error("deployment: l1ChainId missing");
  if (!Array.isArray(d.targets)) throw new Error("deployment: targets missing");
  const targets = d.targets.map((t: unknown, i: number): Target => {
    if (typeof t !== "object" || t === null) throw new Error(`deployment: targets[${i}] not an object`);
    const r = t as Record<string, unknown>;
    if (typeof r.name !== "string" || typeof r.chainId !== "number" || typeof r.rpcEnv !== "string") {
      throw new Error(`deployment: targets[${i}] needs name, chainId and rpcEnv`);
    }
    // Files written before OP Stack targets existed have no kind: they are all Arbitrum.
    const kind = r.kind === undefined ? "arbitrum" : r.kind;
    if (kind !== "arbitrum" && kind !== "op") throw new Error(`deployment: targets[${i}].kind must be arbitrum or op`);
    return {
      name: r.name,
      chainId: r.chainId,
      kind,
      ...(kind === "arbitrum"
        ? { inbox: addr(r.inbox, `targets[${i}].inbox`) }
        : { messenger: addr(r.messenger, `targets[${i}].messenger`) }),
      relay: addr(r.relay, `targets[${i}].relay`),
      mirror: addr(r.mirror, `targets[${i}].mirror`),
      rpcEnv: r.rpcEnv,
      explorer: typeof r.explorer === "string" ? r.explorer : undefined,
    };
  });
  return {
    network: d.network,
    l1ChainId: d.l1ChainId,
    lamp: d.lamp === null || d.lamp === undefined ? null : addr(d.lamp, "lamp"),
    l1Explorer: typeof d.l1Explorer === "string" ? d.l1Explorer : undefined,
    targets,
  };
}

/** Telegram user ids allowed to run /relay, from a comma-separated list. */
export function parseIds(list: string | undefined): Set<number> {
  const ids = new Set<number>();
  for (const part of (list ?? "").split(",")) {
    const n = Number(part.trim());
    if (part.trim() !== "" && Number.isSafeInteger(n)) ids.add(n);
  }
  return ids;
}

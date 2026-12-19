import { formatEther, formatGwei } from "viem";
import type { Report, TargetReport } from "./keeper";

function time(seconds: bigint): string {
  if (seconds === 0n) return "never";
  return new Date(Number(seconds) * 1000).toISOString().replace(".000Z", "Z");
}

function age(now: bigint, then: bigint): string {
  if (then === 0n) return "never";
  const s = Number(now - then);
  if (s < 3600) return `${Math.max(0, Math.round(s / 60))} min ago`;
  if (s < 172_800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

function tx(explorer: string | undefined, hash: string): string {
  return explorer ? `${explorer.replace(/\/$/, "")}/tx/${hash}` : hash;
}

/** Whether a copy has gone without an update for longer than `staleSeconds`. */
export function isStale(r: TargetReport, now: bigint, staleSeconds: number): boolean {
  return !("error" in r) && now - r.mirror.observedAt > BigInt(staleSeconds);
}

function line(r: TargetReport, report: Report, staleSeconds?: number): string {
  const explorer = report.l1Explorer;
  if ("error" in r) return `${r.target.name}: error, ${r.error}`;
  const m = r.mirror;
  const parts = [
    `${r.target.name}: threat ${m.threat}, warning ${m.warning}, observed ${age(report.now, m.observedAt)}`,
  ];
  if (staleSeconds !== undefined && isStale(r, report.now, staleSeconds)) {
    parts.push(`  STALE: no update for over ${Math.round(staleSeconds / 86_400)} days; relays are not landing`);
  }
  if (r.skipped) parts.push(`  endpoints down: ${r.skipped.join(", ")}`);
  const d = r.decision;
  if (!d.relay && d.why === "pending" && d.pending) {
    parts.push(`  relay on its way, sent ${age(report.now, d.pending.timestamp)}: ${tx(explorer, d.pending.txHash)}`);
  } else if (d.relay) {
    const what = d.reason === "change" ? "behind the lamp" : d.reason === "heartbeat" ? "heartbeat due" : "manual relay";
    if (r.sent) {
      parts.push(`  ${what}: relay ${r.sent.status === "success" ? "sent" : "REVERTED"}, ${tx(explorer, r.sent.hash)}`);
    } else if (r.dryRun) {
      parts.push(`  ${what}: would relay, no keeper key configured`);
    } else {
      parts.push(`  ${what}`);
    }
    if (r.missed) {
      const check = r.target.kind === "op" ? "check its message on the L2 messenger" : "check its ticket";
      parts.push(`  an earlier relay carried this state but has not landed: ${tx(explorer, r.missed)}; ${check}`);
    }
    if (r.fees?.l1Gas !== undefined) {
      parts.push(`  fees: no ETH sent; about ${r.fees.l1Gas} Ethereum gas buys ${r.fees.gasLimit} L2 gas`);
    } else if (r.fees) {
      parts.push(
        `  fees: up to ${formatEther(r.fees.value)} ETH (gas ${r.fees.gasLimit} at ${formatGwei(r.fees.maxFeePerGas)} gwei)`,
      );
    }
  }
  return parts.join("\n");
}

/** Plain-text status, used by /status, the CLI and the alerts. */
export function statusText(report: Report, staleSeconds?: number): string {
  if (!report.configured) {
    return `Davy keeper (${report.network}): no lamp or mirrors deployed yet.`;
  }
  const lamp = report.lamp!;
  const head = [
    `Davy Lamp (${report.network})`,
    `Ethereum: threat ${lamp.threat}, warning ${lamp.warning}, last change ${time(lamp.lastChange)}`,
  ];
  if (report.l1Skipped) head.push(`  Ethereum endpoints down: ${report.l1Skipped.join(", ")}`);
  const body = report.targets.map((t) => line(t, report, staleSeconds));
  const foot =
    report.balance !== undefined ? [`Keeper ${report.keeper}: ${formatEther(report.balance)} ETH`] : [];
  return [...head, ...body, ...foot].join("\n");
}

export interface Alert {
  text: string;
  /** Throttled: hourly for errors, dry runs and stale copies; every six hours for low balance and endpoints. */
  kind: "relay" | "error" | "dry-run" | "low-balance" | "stale" | "endpoints";
}

/** What a cron pass should tell the alert chat. Empty when there is nothing to say. */
export function alerts(report: Report, lowBalanceWei: bigint, staleSeconds?: number): Alert[] {
  const out: Alert[] = [];
  if (!report.configured || !report.lamp) return out;
  const lamp = report.lamp;
  for (const r of report.targets) {
    if ("error" in r) {
      out.push({ kind: "error", text: `Keeper error on ${r.target.name}: ${r.error}` });
      continue;
    }
    if (staleSeconds !== undefined && isStale(r, report.now, staleSeconds)) {
      out.push({
        kind: "stale",
        text: `${r.target.name} copy is stale: last update ${age(report.now, r.mirror.observedAt)}. Relays are not landing; integrators requiring a fresh copy are blocked.`,
      });
    }
    if (r.skipped) out.push({ kind: "endpoints", text: `${r.target.name}: RPC endpoints down, using the others: ${r.skipped.join(", ")}` });
    if (r.sent) {
      const reason = r.decision.relay ? r.decision.reason : "relay";
      const levels = `threat ${lamp.threat}, warning ${lamp.warning}`;
      const prefix =
        reason === "change" && (lamp.threat > r.mirror.threat || lamp.warning > r.mirror.warning)
          ? `Davy Lamp level change (${levels}).`
          : `Davy ${reason}.`;
      out.push({ kind: "relay", text: `${prefix}\n${line(r, report)}` });
    } else if (r.dryRun) {
      out.push({ kind: "dry-run", text: line(r, report) });
    }
  }
  if (report.l1Skipped) {
    out.push({ kind: "endpoints", text: `Ethereum RPC endpoints down, using the others: ${report.l1Skipped.join(", ")}` });
  }
  if (report.balance !== undefined && report.balance < lowBalanceWei) {
    out.push({
      kind: "low-balance",
      text: `Keeper wallet ${report.keeper} is low: ${formatEther(report.balance)} ETH. Relays will fail when it runs out.`,
    });
  }
  return out;
}

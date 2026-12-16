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

function line(r: TargetReport, report: Report): string {
  const explorer = report.l1Explorer;
  if ("error" in r) return `${r.target.name}: error, ${r.error}`;
  const m = r.mirror;
  const parts = [
    `${r.target.name}: threat ${m.threat}, warning ${m.warning}, observed ${age(report.now, m.observedAt)}`,
  ];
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
      parts.push(`  an earlier relay carried this state but has not landed: ${tx(explorer, r.missed)}; check its ticket`);
    }
    if (r.fees) {
      parts.push(
        `  fees: up to ${formatEther(r.fees.value)} ETH (gas ${r.fees.gasLimit} at ${formatGwei(r.fees.maxFeePerGas)} gwei)`,
      );
    }
  }
  return parts.join("\n");
}

/** Plain-text status, used by /status, the CLI and the alerts. */
export function statusText(report: Report): string {
  if (!report.configured) {
    return `Davy keeper (${report.network}): no lamp or mirrors deployed yet.`;
  }
  const lamp = report.lamp!;
  const head = [
    `Davy Lamp (${report.network})`,
    `Ethereum: threat ${lamp.threat}, warning ${lamp.warning}, last change ${time(lamp.lastChange)}`,
  ];
  const body = report.targets.map((t) => line(t, report));
  const foot =
    report.balance !== undefined ? [`Keeper ${report.keeper}: ${formatEther(report.balance)} ETH`] : [];
  return [...head, ...body, ...foot].join("\n");
}

export interface Alert {
  text: string;
  /** Throttled alerts are sent at most hourly (errors, dry runs) or every six hours (low balance). */
  kind: "relay" | "error" | "dry-run" | "low-balance";
}

/** What a cron pass should tell the alert chat. Empty when there is nothing to say. */
export function alerts(report: Report, lowBalanceWei: bigint): Alert[] {
  const out: Alert[] = [];
  if (!report.configured || !report.lamp) return out;
  const lamp = report.lamp;
  for (const r of report.targets) {
    if ("error" in r) {
      out.push({ kind: "error", text: `Keeper error on ${r.target.name}: ${r.error}` });
      continue;
    }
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
  if (report.balance !== undefined && report.balance < lowBalanceWei) {
    out.push({
      kind: "low-balance",
      text: `Keeper wallet ${report.keeper} is low: ${formatEther(report.balance)} ETH. Relays will fail when it runs out.`,
    });
  }
  return out;
}

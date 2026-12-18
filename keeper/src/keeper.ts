import type { Account, PublicClient } from "viem";
import { latestRelay, quote, readLamp, readMirror, sendRelay } from "./chain";
import { connect, errorText, type Connection } from "./rpc";
import type { Deployment, Policy, Target } from "./config";
import { behind, decide, type Decision, type Fees, type LampState, type MirrorState } from "./decide";

/** Everything the keeper needs from its environment. */
export interface KeeperEnv {
  deployment: Deployment;
  policy: Policy;
  /** Ethereum or Sepolia endpoints, in order of preference. */
  l1Urls: string[];
  /** Endpoints by environment variable name, for the targets' `rpcEnv`, in order of preference. */
  rpc: Record<string, string[] | undefined>;
  /** Absent means read-only: the keeper reports what it would do. */
  account?: Account;
  now?: () => bigint;
  /** L1 blocks to search for a relay still on its way (12 s blocks). */
  lookbackBlocks?: bigint;
}

export type TargetReport =
  | {
      target: Target;
      mirror: MirrorState;
      decision: Decision;
      fees?: Fees;
      sent?: { hash: string; status: "success" | "reverted" };
      dryRun?: boolean;
      /** An earlier relay carried the lamp's current state but the mirror still lacks it. */
      missed?: string;
      /** Endpoints left out for this chain (down or on the wrong chain), by host. */
      skipped?: string[];
    }
  | { target: Target; error: string };

export interface Report {
  network: string;
  configured: boolean;
  lamp?: LampState;
  now: bigint;
  /** Explorer for Ethereum transactions (relays are sent there). */
  l1Explorer?: string;
  balance?: bigint;
  keeper?: string;
  /** Ethereum endpoints left out, by host. */
  l1Skipped?: string[];
  targets: TargetReport[];
}

/**
 * One keeper pass. Reads the lamp once, then for each mirror decides, prices and (with an account) sends a
 * relay. `mode` "status" never sends; "manual" relays every mirror that has no ticket on its way. A failure
 * on one mirror is reported and does not stop the others.
 */
export async function run(env: KeeperEnv, mode: "auto" | "manual" | "status" = "auto"): Promise<Report> {
  const { deployment, policy } = env;
  const now = env.now?.() ?? BigInt(Math.floor(Date.now() / 1000));
  const lampAddress = deployment.lamp;
  if (lampAddress === null || deployment.targets.length === 0) {
    return { network: deployment.network, configured: false, now, targets: [] };
  }
  const l1c = await connect(deployment.l1ChainId === 1 ? "Ethereum" : "Sepolia", env.l1Urls, deployment.l1ChainId);
  const l1 = l1c.client;
  const lamp = await readLamp(l1, lampAddress).catch((e: unknown) => {
    throw new Error(`reading the lamp failed: ${errorText(e)}`);
  });
  const balance = env.account ? await l1.getBalance({ address: env.account.address }) : undefined;
  const lookback = env.lookbackBlocks ?? BigInt(Math.ceil(policy.pendingSeconds / 12)) + 10n;

  const one = (target: Target): Promise<TargetReport> =>
    runTarget(env, l1c, lamp, target, now, lookback, mode).catch((e: unknown) => ({ target, error: errorText(e) }));
  // Status only reads, so one slow chain must not hold up the others. Relays send L1 transactions
  // from one account and stay sequential so their nonces cannot collide.
  const targets: TargetReport[] = [];
  if (mode === "status") targets.push(...(await Promise.all(deployment.targets.map(one))));
  else for (const target of deployment.targets) targets.push(await one(target));
  return {
    network: deployment.network,
    configured: true,
    l1Explorer: deployment.l1Explorer,
    lamp,
    now, balance, keeper: env.account?.address, l1Skipped: l1c.skipped.length ? l1c.skipped : undefined, targets };
}

async function runTarget(
  env: KeeperEnv,
  l1c: Connection,
  lamp: LampState,
  target: Target,
  now: bigint,
  lookback: bigint,
  mode: "auto" | "manual" | "status",
): Promise<TargetReport> {
  const l1: PublicClient = l1c.client;
  const l2c = await connect(target.name, env.rpc[target.rpcEnv] ?? [], target.chainId);
  const l2 = l2c.client;
  const skipped = l2c.skipped.length ? l2c.skipped : undefined;
  const [mirror, recent] = await Promise.all([
    readMirror(l2, target.mirror).catch((e: unknown) => {
      throw new Error(`reading the copy failed: ${errorText(e)}`);
    }),
    latestRelay(l1, target.relay, lookback).catch((e: unknown) => {
      throw new Error(`reading recent relays on Ethereum failed: ${errorText(e)}`);
    }),
  ]);
  const decision = decide(lamp, mirror, recent, now, env.policy, mode === "manual");
  if (!decision.relay || mode === "status") return { target, mirror, decision, skipped };

  const missed =
    decision.reason === "change" && recent !== null && !behind(lamp, recent) ? recent.txHash : undefined;
  const f = await quote(l1, l2, target, env.policy);
  if (!env.account) return { target, mirror, decision, fees: f, dryRun: true, missed, skipped };
  const sent = await sendRelay(l1, l1c.transport, env.account, target, f);
  return { target, mirror, decision, fees: f, sent, missed, skipped };
}

import type { Account, PublicClient } from "viem";
import { client, latestRelay, quote, readLamp, readMirror, sendRelay } from "./chain";
import type { Deployment, Policy, Target } from "./config";
import { behind, decide, type Decision, type Fees, type LampState, type MirrorState } from "./decide";

/** Everything the keeper needs from its environment. */
export interface KeeperEnv {
  deployment: Deployment;
  policy: Policy;
  l1Url: string;
  /** RPC URLs by environment variable name, for the targets' `rpcEnv`. */
  rpc: Record<string, string | undefined>;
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
  targets: TargetReport[];
}

function message(e: unknown): string {
  const text = e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message : String(e);
  return text.split("\n")[0]!.slice(0, 300);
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
  const l1 = client(env.l1Url);
  const l1Chain = await l1.getChainId();
  if (l1Chain !== deployment.l1ChainId) {
    throw new Error(`L1 RPC serves chain ${l1Chain}, the ${deployment.network} deployment expects ${deployment.l1ChainId}`);
  }
  const lamp = await readLamp(l1, lampAddress);
  const balance = env.account ? await l1.getBalance({ address: env.account.address }) : undefined;
  const lookback = env.lookbackBlocks ?? BigInt(Math.ceil(policy.pendingSeconds / 12)) + 10n;

  const one = (target: Target): Promise<TargetReport> =>
    runTarget(env, l1, lamp, target, now, lookback, mode).catch((e: unknown) => ({ target, error: message(e) }));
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
    now, balance, keeper: env.account?.address, targets };
}

async function runTarget(
  env: KeeperEnv,
  l1: PublicClient,
  lamp: LampState,
  target: Target,
  now: bigint,
  lookback: bigint,
  mode: "auto" | "manual" | "status",
): Promise<TargetReport> {
  const url = env.rpc[target.rpcEnv];
  if (!url) throw new Error(`${target.rpcEnv} is not set`);
  const l2 = client(url);
  const chain = await l2.getChainId();
  if (chain !== target.chainId) throw new Error(`${target.rpcEnv} serves chain ${chain}, expected ${target.chainId}`);
  const [mirror, recent] = await Promise.all([readMirror(l2, target.mirror), latestRelay(l1, target.relay, lookback)]);
  const decision = decide(lamp, mirror, recent, now, env.policy, mode === "manual");
  if (!decision.relay || mode === "status") return { target, mirror, decision };

  const missed =
    decision.reason === "change" && recent !== null && !behind(lamp, recent) ? recent.txHash : undefined;
  const f = await quote(l1, l2, target, env.policy);
  if (!env.account) return { target, mirror, decision, fees: f, dryRun: true, missed };
  const sent = await sendRelay(l1, env.l1Url, env.account, target, f);
  return { target, mirror, decision, fees: f, sent, missed };
}

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem";
import mainnet from "../deployments/mainnet.json";
import testnet from "../deployments/testnet.json";
import { defaultPolicy, parseDeployment, type Deployment } from "./config";
import type { KeeperEnv } from "./keeper";
import { publicRpcs, splitUrls, urlsFor } from "./rpc";

/** Worker bindings and the CLI's environment share these names. */
export interface Env {
  NETWORK?: string;
  L1_RPC_URL?: string;
  /** Fallbacks for L1_RPC_URL by network, the names the rest of the repo's .env uses. */
  ETH_RPC_URL?: string;
  SEPOLIA_RPC_URL?: string;
  ARBITRUM_RPC_URL?: string;
  ROBINHOOD_RPC_URL?: string;
  ARBITRUM_SEPOLIA_RPC_URL?: string;
  ROBINHOOD_TESTNET_RPC_URL?: string;
  BASE_RPC_URL?: string;
  BASE_SEPOLIA_RPC_URL?: string;
  KEEPER_PRIVATE_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALERT_CHAT_ID?: string;
  TELEGRAM_ADMIN_IDS?: string;
  TELEGRAM_BOT_NAME?: string;
}

export function deploymentFor(network: string | undefined): Deployment {
  if (network === "mainnet") return parseDeployment(mainnet);
  if (network === undefined || network === "testnet") return parseDeployment(testnet);
  throw new Error(`NETWORK must be testnet or mainnet, not ${network}`);
}

export function accountFrom(key: string | undefined): Account | undefined {
  if (!key) return undefined;
  const hex = key.startsWith("0x") ? key : `0x${key}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new Error("KEEPER_PRIVATE_KEY is not a 32-byte hex key");
  return privateKeyToAccount(hex as `0x${string}`);
}

/**
 * RPC endpoints for every chain. Each variable may hold several comma-separated URLs; the public endpoints in
 * rpc.ts follow them as fallbacks, and every one is checked for the right chain id before use.
 */
export function keeperEnv(env: Env, deployment = deploymentFor(env.NETWORK)): KeeperEnv {
  const vars = env as Record<string, string | undefined>;
  const l1Name = deployment.l1ChainId === 1 ? "ETH_RPC_URL" : "SEPOLIA_RPC_URL";
  const l1Urls = [...new Set([...splitUrls(env.L1_RPC_URL), ...urlsFor(l1Name, vars[l1Name])])];
  if (l1Urls.length === 0) throw new Error("L1_RPC_URL is not set");
  const names = new Set([...Object.keys(publicRpcs), ...deployment.targets.map((t) => t.rpcEnv)]);
  const rpc = Object.fromEntries([...names].map((n) => [n, urlsFor(n, vars[n])]));
  return {
    deployment,
    policy: defaultPolicy,
    l1Urls,
    rpc,
    account: accountFrom(env.KEEPER_PRIVATE_KEY),
  };
}

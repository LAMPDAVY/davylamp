import { createPublicClient, fallback, http, type PublicClient, type Transport } from "viem";

/**
 * Public endpoints tried after any URL you set, in order. Each is checked for the right chain id before use,
 * and a chain is read through every endpoint that passes, so one endpoint going down (as Robinhood's own
 * RPCs did on 2026-12-18) does not stop the keeper. Logs come from the first endpoint that answers; the
 * last ones in each list limit log ranges and serve only as a last resort.
 */
export const publicRpcs: Record<string, string[]> = {
  ETH_RPC_URL: ["https://ethereum-rpc.publicnode.com", "https://mainnet.gateway.tenderly.co", "https://eth.drpc.org"],
  SEPOLIA_RPC_URL: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.gateway.tenderly.co",
    "https://sepolia.drpc.org",
  ],
  ARBITRUM_RPC_URL: [
    "https://arb1.arbitrum.io/rpc",
    "https://arbitrum-one-rpc.publicnode.com",
    "https://arbitrum.gateway.tenderly.co",
    "https://arbitrum.drpc.org",
  ],
  ARBITRUM_SEPOLIA_RPC_URL: [
    "https://sepolia-rollup.arbitrum.io/rpc",
    "https://arbitrum-sepolia-rpc.publicnode.com",
    "https://arbitrum-sepolia.gateway.tenderly.co",
    "https://arbitrum-sepolia.drpc.org",
  ],
  ROBINHOOD_RPC_URL: ["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org", "https://4663.rpc.thirdweb.com"],
  BASE_RPC_URL: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org"],
  BASE_SEPOLIA_RPC_URL: [
    "https://sepolia.base.org",
    "https://base-sepolia-rpc.publicnode.com",
    "https://base-sepolia.drpc.org",
  ],
  ROBINHOOD_TESTNET_RPC_URL: [
    "https://rpc.testnet.chain.robinhood.com",
    "https://robinhood-testnet.drpc.org",
    "https://46630.rpc.thirdweb.com",
  ],
};

/** A comma-separated list of URLs, as one environment variable may hold several. */
export function splitUrls(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** Your URLs first, then the public ones, without duplicates. */
export function urlsFor(name: string, set: string | undefined): string[] {
  return [...new Set([...splitUrls(set), ...(publicRpcs[name] ?? [])])];
}

/** The host of a URL. Paths and queries often carry API keys, so messages show hosts only. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an invalid URL";
  }
}

/** Replaces every URL in a message by its host, so an error never leaks an API key. */
export function redact(text: string): string {
  return text.replace(/\b(?:https?|wss?):\/\/[^\s"'<>),]+/gi, (u) => hostOf(u));
}

/** One line from any error, without URLs, at most 300 characters. */
export function errorText(e: unknown): string {
  const text = e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message : String(e);
  return redact(text.split("\n")[0]!).slice(0, 300);
}

export interface Connection {
  client: PublicClient;
  /** For wallet clients that must send through the same endpoints. */
  transport: Transport;
  /** Hosts of the endpoints in use, in order, and of those left out with the reason. */
  used: string[];
  skipped: string[];
}

const PROBE_TIMEOUT = 6_000;

function transportFor(urls: string[]): Transport {
  const one = (u: string) => http(u, { retryCount: 0, timeout: 8_000 });
  return urls.length === 1 ? one(urls[0]!) : fallback(urls.map(one), { retryCount: 1 });
}

/**
 * Checks every URL's chain id in parallel and connects through those that answer with `chainId`, in the
 * order given. Throws a readable error naming each host and why it was left out when none passes.
 */
export async function connect(label: string, urls: string[], chainId: number): Promise<Connection> {
  if (urls.length === 0) throw new Error(`${label}: no RPC URL configured`);
  const checks = await Promise.all(
    urls.map(async (url) => {
      try {
        const id = await createPublicClient({ transport: http(url, { retryCount: 0, timeout: PROBE_TIMEOUT }) }).getChainId();
        return id === chainId ? { url } : { url, why: `serves chain ${id}` };
      } catch (e) {
        return { url, why: errorText(e).includes("took too long") ? "timed out" : "did not answer" };
      }
    }),
  );
  const good = checks.filter((c) => !c.why).map((c) => c.url);
  const skipped = checks.filter((c) => c.why).map((c) => `${hostOf(c.url)} (${c.why})`);
  if (good.length === 0) throw new Error(`${label}: no working RPC, ${skipped.join(", ")}`);
  const transport = transportFor(good);
  return { client: createPublicClient({ transport }), transport, used: good.map(hostOf), skipped };
}

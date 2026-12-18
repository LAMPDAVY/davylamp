import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connect, errorText, hostOf, redact, splitUrls, urlsFor } from "../../src/rpc";

describe("urls", () => {
  test("comma-separated lists, trimmed, empties dropped", () => {
    expect(splitUrls(" https://a , ,https://b ")).toEqual(["https://a", "https://b"]);
    expect(splitUrls(undefined)).toEqual([]);
  });
  test("set URLs come before the public ones, once each", () => {
    const urls = urlsFor("SEPOLIA_RPC_URL", "https://mine,https://sepolia.drpc.org");
    expect(urls[0]).toBe("https://mine");
    expect(urls.filter((u) => u === "https://sepolia.drpc.org").length).toBe(1);
    expect(urlsFor("UNKNOWN_RPC_URL", undefined)).toEqual([]);
  });
});

describe("redaction", () => {
  test("messages keep hosts and drop paths, where API keys live", () => {
    const msg = 'HTTP request failed. URL: https://eth-sepolia.g.alchemy.com/v2/SECRETKEY123 Status: 429';
    expect(redact(msg)).toBe("HTTP request failed. URL: eth-sepolia.g.alchemy.com Status: 429");
    expect(redact("wss://node.example/ws?key=abc and https://x.io/rpc/KEY")).toBe("node.example and x.io");
    expect(hostOf("not a url")).toBe("an invalid URL");
    const e = Object.assign(new Error("long\nsecond line https://a.b/KEY"), { shortMessage: "failed at https://a.b/KEY" });
    expect(errorText(e)).toBe("failed at a.b");
  });
});

// A tiny JSON-RPC server per behaviour: one answers for chain 1, one for chain 5, one never answers.
const servers: ReturnType<typeof Bun.serve>[] = [];
const rpcServer = (chainId: number | null) => {
  const s = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const body = (await req.json()) as { id: number; method: string };
      if (chainId === null) return new Response("down", { status: 503 });
      const result = body.method === "eth_chainId" ? `0x${chainId.toString(16)}` : body.method === "eth_blockNumber" ? "0x10" : null;
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  servers.push(s);
  return `http://127.0.0.1:${s.port}/rpc/SECRET`;
};
let good = "", wrong = "", down = "";
beforeAll(() => {
  good = rpcServer(1);
  wrong = rpcServer(5);
  down = rpcServer(null);
});
afterAll(() => {
  for (const s of servers) s.stop(true);
});

describe("connect", () => {
  test("keeps endpoints on the right chain and names the others by host", async () => {
    const c = await connect("Ethereum", [down, wrong, good], 1);
    expect(c.used).toEqual([hostOf(good)]);
    expect(c.skipped).toEqual([`${hostOf(down)} (did not answer)`, `${hostOf(wrong)} (serves chain 5)`]);
    expect(await c.client.getBlockNumber()).toBe(16n);
  });
  test("a readable error, without paths, when none works", async () => {
    const err = await connect("Robinhood Chain testnet", [down, wrong], 1).catch((e: Error) => e.message);
    expect(err).toContain("Robinhood Chain testnet: no working RPC");
    expect(err).toContain("serves chain 5");
    expect(err).not.toContain("SECRET");
    expect(await connect("X", [], 1).catch((e: Error) => e.message)).toBe("X: no RPC URL configured");
  });
});

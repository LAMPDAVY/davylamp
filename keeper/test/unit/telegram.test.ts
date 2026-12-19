import { afterEach, describe, expect, test } from "bun:test";
import { parseDeployment, parseIds } from "../../src/config";
import { alerts } from "../../src/format";
import { publicRpcs } from "../../src/rpc";
import type { Report } from "../../src/keeper";
import { isAdmin, parseCommand, secretMatches } from "../../src/telegram";
import worker, { allowed } from "../../src/worker";

const msg = (text: string, from = 7) => ({ message: { chat: { id: -100 }, from: { id: from }, text } });

describe("commands", () => {
  test("parses commands, with and without the bot name", () => {
    expect(parseCommand(msg("/status"))).toEqual({ name: "status", chatId: -100, fromId: 7 });
    expect(parseCommand(msg("/relay@DavyBot now"), "davybot")?.name).toBe("relay");
    expect(parseCommand(msg("/start"))?.name).toBe("help");
  });
  test("ignores other bots, other text and unknown commands", () => {
    expect(parseCommand(msg("/status@OtherBot"), "DavyBot")).toBeNull();
    expect(parseCommand(msg("hello"))).toBeNull();
    expect(parseCommand(msg("/withdraw"))).toBeNull();
    expect(parseCommand({})).toBeNull();
  });
  test("admins come from a comma-separated list", () => {
    const admins = parseIds("7, 8,,x");
    expect([...admins]).toEqual([7, 8]);
    expect(isAdmin(parseCommand(msg("/relay", 7))!, admins)).toBe(true);
    expect(isAdmin(parseCommand(msg("/relay", 9))!, admins)).toBe(false);
    expect(isAdmin({ name: "relay", chatId: 1, fromId: null }, admins)).toBe(false);
  });
  test("webhook secret must match exactly", async () => {
    expect(await secretMatches("s3cret", "s3cret")).toBe(true);
    expect(await secretMatches("s3cre", "s3cret")).toBe(false);
    expect(await secretMatches(null, "s3cret")).toBe(false);
    expect(await secretMatches("anything", undefined)).toBe(false);
    expect(await secretMatches("", "")).toBe(false);
  });
});

describe("environment", () => {
  test("your URLs first, then the public fallbacks, ignoring empty values", async () => {
    const { keeperEnv } = await import("../../src/env");
    const { publicRpcs } = await import("../../src/rpc");
    const t = keeperEnv({ NETWORK: "testnet", ARBITRUM_SEPOLIA_RPC_URL: "" });
    expect(t.l1Urls).toEqual(publicRpcs.SEPOLIA_RPC_URL!);
    expect(t.rpc.ARBITRUM_SEPOLIA_RPC_URL).toEqual(publicRpcs.ARBITRUM_SEPOLIA_RPC_URL!);
    expect(t.rpc.ROBINHOOD_TESTNET_RPC_URL!.length).toBeGreaterThan(1);
    const m = keeperEnv({ NETWORK: "mainnet", ETH_RPC_URL: "https://mine" });
    expect(m.l1Urls[0]).toBe("https://mine");
    expect(m.l1Urls.slice(1)).toEqual(publicRpcs.ETH_RPC_URL!);
    const both = keeperEnv({ NETWORK: "mainnet", L1_RPC_URL: "https://l1, https://l1b", ETH_RPC_URL: "https://mine" });
    expect(both.l1Urls.slice(0, 3)).toEqual(["https://l1", "https://l1b", "https://mine"]);
    const dup = keeperEnv({ NETWORK: "testnet", SEPOLIA_RPC_URL: publicRpcs.SEPOLIA_RPC_URL![1] });
    expect(dup.l1Urls.length).toBe(publicRpcs.SEPOLIA_RPC_URL!.length);
    expect(() => keeperEnv({ NETWORK: "devnet" })).toThrow("NETWORK");
    expect(() => keeperEnv({ KEEPER_PRIVATE_KEY: "0x12" })).toThrow("32-byte");
  });
});

describe("deployment files", () => {
  test("rejects a bad address", () => {
    const base = { network: "t", l1ChainId: 1, lamp: null };
    const t = { name: "a", chainId: 2, rpcEnv: "X", inbox: "0x1", relay: "0x1", mirror: "0x1" };
    expect(() => parseDeployment({ ...base, targets: [t] })).toThrow("targets[0].inbox");
    expect(parseDeployment({ ...base, targets: [] }).lamp).toBeNull();
  });

  test("reads a target's rollup family, Arbitrum when a file predates the field", () => {
    const base = { network: "t", l1ChainId: 1, lamp: null };
    const a = "0x0000000000000000000000000000000000000001";
    const old = { name: "a", chainId: 2, rpcEnv: "X", inbox: a, relay: a, mirror: a };
    expect(parseDeployment({ ...base, targets: [old] }).targets[0]!.kind).toBe("arbitrum");
    const op = { name: "Base", chainId: 8453, rpcEnv: "BASE_RPC_URL", kind: "op", messenger: a, relay: a, mirror: a };
    const parsed = parseDeployment({ ...base, targets: [op] }).targets[0]!;
    expect(parsed.kind).toBe("op");
    expect(parsed.messenger).toBe(a);
    expect(parsed.inbox).toBeUndefined();
    expect(() => parseDeployment({ ...base, targets: [{ ...op, messenger: undefined }] })).toThrow(
      "targets[0].messenger",
    );
    expect(() => parseDeployment({ ...base, targets: [{ ...op, kind: "zk" }] })).toThrow("targets[0].kind");
  });

  test("the Base fallbacks are known", () => {
    expect(publicRpcs.BASE_RPC_URL!.length).toBeGreaterThan(1);
    expect(publicRpcs.BASE_SEPOLIA_RPC_URL!.length).toBeGreaterThan(1);
  });
});

describe("alerts", () => {
  const target = {
    name: "Arbitrum One",
    chainId: 42161,
    kind: "arbitrum",
    inbox: "0x0000000000000000000000000000000000000001",
    relay: "0x0000000000000000000000000000000000000002",
    mirror: "0x0000000000000000000000000000000000000003",
    rpcEnv: "ARBITRUM_RPC_URL",
  } as const;
  const report: Report = {
    network: "mainnet",
    configured: true,
    now: 2_000n,
    lamp: { threat: 1, warning: 1, lastChange: 1_900n },
    balance: 1n,
    keeper: "0xkeeper",
    targets: [
      {
        target,
        mirror: { threat: 0, warning: 1, lastChange: 10n, observedAt: 1000n, receivedAt: 1000n },
        decision: { relay: true, reason: "change" },
        sent: { hash: "0xhash", status: "success" },
      },
      { target: { ...target, name: "Robinhood Chain" }, error: "rpc down" },
    ],
  };
  test("a level change, an error and a low balance", () => {
    const out = alerts(report, 10n);
    expect(out.map((a) => a.kind)).toEqual(["relay", "error", "low-balance"]);
    expect(out[0]!.text).toContain("level change");
    expect(out[0]!.text).toContain("0xhash");
  });
  test("throttling: relays always, errors hourly, low balance every six hours", () => {
    const at = (h: number, m: number) => Date.UTC(2027, 0, 1, h, m);
    expect(allowed("relay", at(3, 40))).toBe(true);
    expect(allowed("error", at(3, 40))).toBe(false);
    expect(allowed("error", at(3, 0))).toBe(true);
    expect(allowed("low-balance", at(3, 0))).toBe(false);
    expect(allowed("low-balance", at(6, 0))).toBe(true);
  });
});

describe("worker", () => {
  const sent: { url: string; body: { chat_id: number; text: string } }[] = [];
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    sent.length = 0;
  });
  const env = {
    NETWORK: "testnet",
    L1_RPC_URL: "http://127.0.0.1:1",
    TELEGRAM_BOT_TOKEN: "token",
    TELEGRAM_WEBHOOK_SECRET: "hook",
    TELEGRAM_ADMIN_IDS: "7",
  };
  async function post(update: unknown, secret?: string): Promise<Response> {
    globalThis.fetch = (async (input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      // Chain RPC calls go through fetch too; they fail here, as an unreachable RPC would.
      if (!url.startsWith("https://api.telegram.org/")) return new Response("unavailable", { status: 503 });
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response("{}");
    }) as unknown as typeof fetch;
    const waits: Promise<unknown>[] = [];
    const headers: Record<string, string> = secret ? { "x-telegram-bot-api-secret-token": secret } : {};
    const res = await worker.fetch(
      new Request("https://k/telegram", { method: "POST", headers, body: JSON.stringify(update) }),
      env,
      { waitUntil: (p) => waits.push(p) },
    );
    await Promise.all(waits);
    return res;
  }

  test("rejects webhook calls without the secret", async () => {
    expect((await post(msg("/status"))).status).toBe(403);
    expect((await post(msg("/status"), "wrong")).status).toBe(403);
    expect(sent).toHaveLength(0);
  });
  test("/relay from a non-admin is refused without touching the chain", async () => {
    expect((await post(msg("/relay", 9), "hook")).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.text).toContain("Only the keeper's admins");
  });
  test("/status when the chain cannot be read says so instead of staying silent", async () => {
    await post(msg("/status"), "hook");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.text).toContain("could not read the chain");
    // The reason names hosts, never full URLs.
    expect(sent[0]!.body.text).toContain("no working RPC");
    expect(sent[0]!.body.text).toContain("sepolia.gateway.tenderly.co (did not answer)");
    expect(sent[0]!.body.text).not.toContain("http");
    expect(sent[0]!.url).toBe("https://api.telegram.org/bottoken/sendMessage");
    expect(sent[0]!.url).toBe("https://api.telegram.org/bottoken/sendMessage");
  });
  test("unknown paths are 404", async () => {
    const res = await worker.fetch(new Request("https://k/admin"), env, { waitUntil: () => {} });
    expect(res.status).toBe(404);
  });
});

// The site's Worker: serves the static pages from ./public and three small APIs.
//
//   POST /api/waitlist   { email }                                  join the mainnet waitlist
//   POST /api/contact    { kind, name, project, contact, chain?, message? }   integrators, sponsors, reviewers
//   GET  /api/relayed?address=0x...                                 has this address relayed the lamp on Sepolia?
//
// What is stored is what the visitor typed, plus a salted hash of their IP for rate limits (never the IP).
// Submissions are forwarded to the team's Telegram chat when the bot secrets are set.
//
// Secrets (wrangler secret put): IP_SALT, and optionally TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.

interface D1Result<T> {
  results: T[];
}
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<unknown>;
}
interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown>;
}
interface Fetcher {
  fetch(request: Request): Promise<Response>;
}
interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  IP_SALT?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** Sepolia RPC used to scan relay events; it must serve logs in ranges of LOG_RANGE blocks. */
  LOG_RPC_URL?: string;
  /** The relay keeper's status endpoint, served here so pages link only to the site. */
  KEEPER_STATUS_URL?: string;
}

const KEEPER_STATUS = "https://davy-keeper.mutingudin12.workers.dev/status";

/** The keeper's /status, fetched server-side and cached for a minute. */
async function keeperStatus(env: Env): Promise<Response> {
  const r = await fetch(env.KEEPER_STATUS_URL ?? KEEPER_STATUS, { cf: { cacheTtl: 60 } } as RequestInit);
  return new Response(r.body, {
    status: r.status,
    headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
  });
}
interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

const KINDS: Record<string, string> = {
  integrator: "Integrate the lamp",
  sponsor: "Sponsor a rung",
  reviewer: "Review the code",
  protocol: "Get a protocol checked",
};
const RELAYS = ["0xA6D0d4B078925FDD6B1ad3664AcA8aD82216c151", "0x38979eb08D79fA545D88fE077A38Fe0F676a83e2"];
const RELAY_DEPLOY_BLOCK = 12349306;
// The two relay families emit different events. Arbitrum: keccak256("Relayed(uint256,uint8,uint8,uint64)"), with the
// ticket id; OP Stack (Base): keccak256("Relayed(uint8,uint8,uint64)"). Either counts as a relay; OP Stack relays
// join RELAYS when the Base copy is deployed.
const RELAYED_TOPICS = [
  "0xd1529f7cd7ee10f9a2f781060e05b73487e9f14cf6bab9c1fa3faef8c1ac1cb5",
  "0x6f9e12010a9c5dc37d582c2a3a227b049f44e0bfed48238cf298ec72a30813f2",
];
const LOG_RANGE = 1000;
const MAX_PER_HOUR = 5;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

async function ipHash(request: Request, env: Env): Promise<string | null> {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ip || !env.IP_SALT) return null;
  const data = new TextEncoder().encode(`${env.IP_SALT}:${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function tooMany(env: Env, hash: string | null): Promise<boolean> {
  if (!hash) return false;
  const since = Date.now() - 3_600_000;
  const row = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM contacts WHERE ip_hash = ?1 AND created_at > ?2) + (SELECT COUNT(*) FROM waitlist WHERE ip_hash = ?1 AND created_at > ?2) AS n",
  )
    .bind(hash, since)
    .first<{ n: number }>();
  return (row?.n ?? 0) >= MAX_PER_HOUR;
}

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

async function readForm(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get("content-type")?.includes("application/json") !== true) return null;
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

async function notify(env: Env, message: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: message, disable_web_page_preview: true }),
  }).catch(() => {});
}

async function waitlist(request: Request, env: Env, ctx: Ctx): Promise<Response> {
  const body = await readForm(request);
  if (!body) return json({ error: "Send the form as JSON." }, 400);
  if (text(body.website, 200)) return json({ ok: true }); // honeypot: bots fill every field
  const email = text(body.email, 320).toLowerCase();
  if (!EMAIL.test(email)) return json({ error: "That does not look like an email address." }, 400);
  const hash = await ipHash(request, env);
  if (await tooMany(env, hash)) return json({ error: "Too many sign-ups from this network. Try again in an hour." }, 429);
  const source = text(body.source, 40) || "site";
  await env.DB.prepare("INSERT OR IGNORE INTO waitlist (email, created_at, source, ip_hash) VALUES (?1, ?2, ?3, ?4)")
    .bind(email, Date.now(), source, hash)
    .run();
  ctx.waitUntil(notify(env, `Davy waitlist: a new sign-up (${source}).`));
  return json({ ok: true });
}

async function contact(request: Request, env: Env, ctx: Ctx): Promise<Response> {
  const body = await readForm(request);
  if (!body) return json({ error: "Send the form as JSON." }, 400);
  if (text(body.website, 200)) return json({ ok: true });
  const kind = text(body.kind, 20);
  const name = text(body.name, 120);
  const project = text(body.project, 160);
  const reach = text(body.contact, 200);
  const chain = text(body.chain, 80);
  const message = text(body.message, 2000);
  if (!KINDS[kind]) return json({ error: "Choose what you would like to do." }, 400);
  if (!name || !project || !reach) return json({ error: "Name, project and a way to reach you are required." }, 400);
  const hash = await ipHash(request, env);
  if (await tooMany(env, hash)) return json({ error: "Too many messages from this network. Try again in an hour." }, 429);
  await env.DB.prepare(
    "INSERT INTO contacts (created_at, kind, name, project, contact, chain, message, ip_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
  )
    .bind(Date.now(), kind, name, project, reach, chain || null, message || null, hash)
    .run();
  ctx.waitUntil(
    notify(
      env,
      [`Davy: ${KINDS[kind]}`, `${name}, ${project}`, `Reach: ${reach}`, chain ? `Chain: ${chain}` : "", message]
        .filter(Boolean)
        .join("\n"),
    ),
  );
  return json({ ok: true });
}

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const out = (await res.json()) as { result?: T; error?: { message: string } };
  if (out.error || out.result === undefined) throw new Error(out.error?.message ?? `${method} failed`);
  return out.result;
}

/** Scans relay events since the last scan, at most once a minute, and records each relay's sender. */
async function scanRelays(env: Env): Promise<number> {
  const url = env.LOG_RPC_URL ?? "https://sepolia.gateway.tenderly.co";
  const meta = await env.DB.prepare("SELECT key, value FROM meta WHERE key IN ('relays_to', 'relays_at')").all<{
    key: string;
    value: string;
  }>();
  const get = (k: string) => meta.results.find((r) => r.key === k)?.value;
  let from = Number(get("relays_to") ?? RELAY_DEPLOY_BLOCK - 1) + 1;
  if (Date.now() - Number(get("relays_at") ?? 0) < 60_000) return from - 1;
  const latest = Number(await rpc<string>(url, "eth_blockNumber", []));
  // Bound one request's work; a later request continues from where this one stopped.
  for (let chunk = 0; chunk < 40 && from <= latest; chunk++) {
    const to = Math.min(from + LOG_RANGE - 1, latest);
    const logs = await rpc<{ transactionHash: string; blockNumber: string; address: string }[]>(url, "eth_getLogs", [
      { address: RELAYS, topics: [RELAYED_TOPICS], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
    ]);
    const rows = [];
    for (const l of logs) {
      const tx = await rpc<{ from: string }>(url, "eth_getTransactionByHash", [l.transactionHash]);
      rows.push(
        env.DB.prepare("INSERT OR IGNORE INTO relays (tx_hash, sender, block, relay) VALUES (?1, ?2, ?3, ?4)").bind(
          l.transactionHash,
          tx.from.toLowerCase(),
          Number(l.blockNumber),
          l.address.toLowerCase(),
        ),
      );
    }
    rows.push(
      env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relays_to', ?1)").bind(String(to)),
      env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('relays_at', ?1)").bind(String(Date.now())),
    );
    await env.DB.batch(rows);
    from = to + 1;
  }
  return from - 1;
}

async function relayed(url: URL, env: Env): Promise<Response> {
  const address = (url.searchParams.get("address") ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) return json({ error: "address must be a 0x address" }, 400);
  let scannedTo: number | null = null;
  try {
    scannedTo = await scanRelays(env);
  } catch {
    // Answer from what is already recorded.
  }
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM relays WHERE sender = ?1").bind(address).first<{ n: number }>();
  return json({ relayed: (row?.n ?? 0) > 0, count: row?.n ?? 0, scannedTo });
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        if (url.pathname === "/api/waitlist" && request.method === "POST") return await waitlist(request, env, ctx);
        if (url.pathname === "/api/contact" && request.method === "POST") return await contact(request, env, ctx);
        if (url.pathname === "/api/relayed" && request.method === "GET") return await relayed(url, env);
        if (url.pathname === "/api/keeper-status" && request.method === "GET") return await keeperStatus(env);
        return json({ error: "not found" }, 404);
      } catch {
        return json({ error: "Something went wrong on our side. Try again in a minute." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};

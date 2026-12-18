import { parseIds } from "./config";
import { keeperEnv, type Env } from "./env";
import { alerts, statusText } from "./format";
import { run, type Report } from "./keeper";
import { errorText } from "./rpc";
import { helpText, isAdmin, parseCommand, secretMatches, send, type Update } from "./telegram";

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}
interface ScheduledController {
  scheduledTime: number;
  cron: string;
}

function json(report: Report): Response {
  const body = JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  return new Response(body, {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
  });
}

/** Throttled alerts go out on the first run of the hour; low balance every six hours. */
export function allowed(kind: string, scheduledTime: number): boolean {
  const d = new Date(scheduledTime);
  const firstOfHour = d.getUTCMinutes() < 10;
  if (kind === "relay") return true;
  if (kind === "low-balance" || kind === "endpoints") return firstOfHour && d.getUTCHours() % 6 === 0;
  return firstOfHour;
}

async function notify(env: Env, text: string): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ALERT_CHAT_ID) return;
  await send(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_ALERT_CHAT_ID, text);
}

export async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  const k = keeperEnv(env);
  let report: Report;
  try {
    report = await run(k, "auto");
  } catch (e) {
    console.error("keeper run failed", errorText(e));
    if (allowed("error", controller.scheduledTime)) await notify(env, `Keeper run failed: ${errorText(e)}`);
    return;
  }
  console.log(statusText(report, k.policy.staleSeconds));
  for (const a of alerts(report, k.policy.lowBalanceWei, k.policy.staleSeconds)) {
    if (allowed(a.kind, controller.scheduledTime)) await notify(env, a.text);
  }
}

async function onCommand(update: Update, env: Env): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN;
  const cmd = parseCommand(update, env.TELEGRAM_BOT_NAME);
  console.log("telegram update", { command: cmd?.name ?? null, hasText: !!update.message?.text, hasToken: !!token });
  if (!token || !cmd) return;
  if (cmd.name === "help") return send(token, cmd.chatId, helpText);
  if (cmd.name === "relay" && !isAdmin(cmd, parseIds(env.TELEGRAM_ADMIN_IDS))) {
    return send(token, cmd.chatId, "Only the keeper's admins can relay from here. /status is open to everyone.");
  }
  try {
    const k = keeperEnv(env);
    if (cmd.name === "relay") await send(token, cmd.chatId, "Relaying; this takes a minute.");
    const report = await run(k, cmd.name === "relay" ? "manual" : "status");
    await send(token, cmd.chatId, statusText(report, k.policy.staleSeconds));
    console.log("telegram reply sent", { command: cmd.name });
  } catch (e) {
    console.error("command failed", errorText(e));
    await send(token, cmd.chatId, `The keeper could not read the chain just now: ${errorText(e)}. Try again in a few minutes.`);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/telegram") {
      const ok = await secretMatches(request.headers.get("x-telegram-bot-api-secret-token"), env.TELEGRAM_WEBHOOK_SECRET);
      if (!ok) return new Response("forbidden", { status: 403 });
      const update = (await request.json().catch(() => ({}))) as Update;
      // Telegram wants a quick 200; the reply is sent separately.
      ctx.waitUntil(onCommand(update, env).catch((e) => console.error("telegram", e instanceof Error ? e.message : e)));
      return new Response("ok");
    }
    if (request.method === "GET" && url.pathname === "/status") {
      const cache = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
      const hit = cache ? await cache.match(request) : undefined;
      if (hit) return hit;
      try {
        const res = json(await run(keeperEnv(env), "status"));
        if (cache) ctx.waitUntil(cache.put(request, res.clone()));
        return res;
      } catch (e) {
        return new Response(JSON.stringify({ error: errorText(e) }), {
          status: 502,
          headers: { "content-type": "application/json", "cache-control": "no-store" },
        });
      }
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(`${helpText}\nGET /status returns the same as JSON.\n`, {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("not found", { status: 404 });
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(scheduled(controller, env));
  },
};

// Fills the bot's non-secret settings in ../.env from the token already there, so no value passes through
// a chat. Before running:
//   1. Create the bot with @BotFather and put its token in .env as TELEGRAM_BOT_TOKEN=...
//   2. Send the bot any message from your own Telegram account (this makes you an admin).
//   3. Optional: add the bot to the alert group or channel and post a message there.
// Then: bun run --cwd keeper setup-bot
// Writes TELEGRAM_BOT_NAME, TELEGRAM_ADMIN_IDS, TELEGRAM_ALERT_CHAT_ID, and a random TELEGRAM_WEBHOOK_SECRET if
// none is set. Prints the bot name and the ids it found, never the token or the secret.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const envPath = join(import.meta.dir, "../../.env");
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("TELEGRAM_BOT_TOKEN is not set in .env. Create the bot with @BotFather and add the token there.");
  process.exit(2);
}

async function api<T>(method: string): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`);
  const out = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!out.ok) {
    console.error(`${method} failed: ${out.description ?? res.status}`);
    process.exit(1);
  }
  return out.result;
}

interface Chat {
  id: number;
  type: string;
  title?: string;
}
interface Update {
  message?: { chat: Chat; from?: { id: number; username?: string } };
  channel_post?: { chat: Chat };
  my_chat_member?: { chat: Chat };
}

const me = await api<{ username: string }>("getMe");
const updates = await api<Update[]>("getUpdates");

const admins = new Map<number, string>();
let group: Chat | undefined;
let privateChat: number | undefined;
for (const u of updates) {
  const chat = u.message?.chat ?? u.channel_post?.chat ?? u.my_chat_member?.chat;
  if (u.message?.chat.type === "private" && u.message.from) {
    admins.set(u.message.from.id, u.message.from.username ?? "");
    privateChat = u.message.chat.id;
  }
  if (chat && chat.type !== "private") group = chat;
}

const current = Object.fromEntries(
  readFileSync(envPath, "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const existingAdmins = (current.TELEGRAM_ADMIN_IDS ?? "").split(",").filter(Boolean);
const adminIds = [...new Set([...existingAdmins, ...[...admins.keys()].map(String)])];

const set: Record<string, string> = { TELEGRAM_BOT_NAME: me.username };
if (adminIds.length > 0) set.TELEGRAM_ADMIN_IDS = adminIds.join(",");
const alert = group?.id ?? privateChat;
if (alert !== undefined) set.TELEGRAM_ALERT_CHAT_ID = String(alert);
if (!current.TELEGRAM_WEBHOOK_SECRET) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  set.TELEGRAM_WEBHOOK_SECRET = Buffer.from(bytes).toString("base64url");
}

let text = readFileSync(envPath, "utf8");
for (const [k, v] of Object.entries(set)) {
  const line = `${k}=${v}`;
  const re = new RegExp(`^${k}=.*$`, "m");
  text = re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, "\n")}${line}\n`;
}
writeFileSync(envPath, text);

console.log(`bot: @${me.username}`);
console.log(`admins: ${adminIds.length ? adminIds.join(", ") : "none yet: send the bot a message, then run again"}`);
console.log(
  `alert chat: ${alert ?? "none yet"}${group ? ` (${group.type}${group.title ? ` "${group.title}"` : ""})` : alert ? " (your private chat)" : ""}`,
);
console.log(`webhook secret: ${set.TELEGRAM_WEBHOOK_SECRET ? "generated" : "kept"}`);
export {};

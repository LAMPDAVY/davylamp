// Points the Telegram bot at the keeper Worker and registers its commands. Run once after deploying:
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... bun scripts/set-webhook.ts https://davy-keeper.<sub>.workers.dev
// Read both values from your shell environment or .env; never paste them into a chat or commit them.
const [base] = process.argv.slice(2);
const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (!base || !token || !secret) {
  console.error("usage: TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... bun scripts/set-webhook.ts <worker url>");
  process.exit(2);
}
if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
  console.error("TELEGRAM_WEBHOOK_SECRET may use only A-Z, a-z, 0-9, _ and -, up to 256 characters");
  process.exit(2);
}

async function call(method: string, body: unknown): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = (await res.json()) as { ok: boolean; description?: string };
  console.log(`${method}: ${out.ok ? "ok" : out.description ?? res.status}`);
  if (!out.ok) process.exit(1);
}

await call("setWebhook", {
  url: `${base.replace(/\/$/, "")}/telegram`,
  secret_token: secret,
  allowed_updates: ["message"],
  drop_pending_updates: true,
});
await call("setMyCommands", {
  commands: [
    { command: "status", description: "Lamp levels on Ethereum and each mirror" },
    { command: "relay", description: "Push the levels to every mirror now (admins)" },
    { command: "help", description: "What this bot does" },
  ],
});
export {};

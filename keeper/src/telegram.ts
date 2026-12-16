/** The parts of a Telegram Update the bot reads. */
export interface Update {
  message?: {
    chat: { id: number };
    from?: { id: number };
    text?: string;
  };
}

export type Command = { name: "status" | "relay" | "help"; chatId: number; fromId: number | null };

/** Parses a bot command, including the `/cmd@BotName` form used in groups. Other messages give null. */
export function parseCommand(update: Update, botName?: string): Command | null {
  const m = update.message;
  const text = m?.text?.trim();
  if (!m || !text || !text.startsWith("/")) return null;
  const [head] = text.split(/\s+/, 1);
  const [cmd, target] = head!.slice(1).split("@", 2);
  if (target && botName && target.toLowerCase() !== botName.toLowerCase()) return null;
  const name = cmd!.toLowerCase();
  const chatId = m.chat.id;
  const fromId = m.from?.id ?? null;
  if (name === "status") return { name: "status", chatId, fromId };
  if (name === "relay") return { name: "relay", chatId, fromId };
  if (name === "help" || name === "start") return { name: "help", chatId, fromId };
  return null;
}

export function isAdmin(cmd: Command, admins: Set<number>): boolean {
  return cmd.fromId !== null && admins.has(cmd.fromId);
}

/** Compares the webhook secret header without leaking its length or prefix through timing. */
export async function secretMatches(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!expected || given === null) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export const helpText = [
  "Davy Lamp keeper.",
  "/status: the lamp's levels on Ethereum and on each mirror.",
  "/relay: push the levels to every mirror now (admins only).",
  "Anyone can relay without this bot: the relay contracts are permissionless.",
].join("\n");

/** Sends a plain-text message (no Markdown, so nothing needs escaping). Telegram caps a message at 4096. */
export async function send(token: string, chatId: number | string, text: string, fetcher = fetch): Promise<void> {
  const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
  });
  if (!res.ok) {
    // The token is part of the URL; report only the status.
    throw new Error(`telegram sendMessage failed: HTTP ${res.status}`);
  }
}

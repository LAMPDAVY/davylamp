// Public keeper script. Anyone can relay: the relay contracts are permissionless and read the lamp
// themselves, so a caller chooses only the fees.
//
//   bun src/cli.ts status                 read the lamp and every mirror
//   bun src/cli.ts relay                  relay where a mirror is behind or its heartbeat is due
//   bun src/cli.ts relay --force          relay to every mirror that has no relay on its way
//   bun src/cli.ts relay --dry-run        price the relays without sending
//   --deployment <file.json>              use a deployment file instead of NETWORK
//
// Environment: NETWORK (testnet or mainnet), L1_RPC_URL, one RPC URL per mirror (see deployments/*.json),
// and KEEPER_PRIVATE_KEY to send. Without the key every command is read-only.
import { readFileSync } from "node:fs";
import { parseDeployment } from "./config";
import { keeperEnv, type Env } from "./env";
import { statusText } from "./format";
import { run } from "./keeper";

const args = process.argv.slice(2);
const command = args[0] ?? "status";
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (command !== "status" && command !== "relay") {
  console.error("usage: cli.ts status | relay [--force] [--dry-run] [--deployment file.json]");
  process.exit(2);
}

const env = { ...process.env } as Env;
if (flag("--dry-run") || command === "status") delete env.KEEPER_PRIVATE_KEY;
const file = option("--deployment");
const k = keeperEnv(env, file ? parseDeployment(JSON.parse(readFileSync(file, "utf8"))) : undefined);
const report = await run(k, command === "status" ? "status" : flag("--force") ? "manual" : "auto");
console.log(statusText(report, k.policy.staleSeconds));
const failed = report.targets.some((t) => "error" in t || t.sent?.status === "reverted");
process.exit(failed ? 1 : 0);

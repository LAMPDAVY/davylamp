# Davy keeper

Keeps the Davy Lamp's L2 mirrors in step with the lamp on Ethereum. It runs as a Cloudflare Worker on a
ten-minute cron, answers a Telegram bot, and ships as a script anyone can run. Nobody depends on it: the
relay contracts are permissionless and read the lamp themselves, so any caller can relay and a caller
chooses only the fees, never the content.

## What it does on each pass

For every mirror in the deployment file:

1. Read the lamp on Ethereum and the mirror on its L2.
2. Relay when the mirror is behind (a level or `lastChange` is newer on Ethereum), or when its last
   observation is a week old (heartbeat), so that integrators can require a fresh mirror with `isFresh`.
3. Do not relay again while an earlier relay that already carries the current state is younger than 45
   minutes: retryable tickets take minutes to land. After that window a mirror that is still behind gets a
   new ticket, and the report names the ticket that did not land so someone can redeem or investigate it.
4. Price the ticket from live values: the Inbox's own submission-fee formula at the current L1 base fee
   (times 3), the mirror's update gas estimated on L2 from the relay's alias (plus 50 percent), and the L2
   gas price (times 3). The Inbox refunds the unused part to the keeper on L2. OP Stack targets (Base,
   `"kind": "op"` in the deployment file) have nothing to price: `DavyLampOpRelay.relay()` takes no ETH and
   buys its fixed 120,000 L2 gas with Ethereum gas, about 514,000 gas a relay; the report shows that estimate.

A failure on one mirror is reported and does not stop the others.

## Telegram

| Command | Who | Effect |
|---|---|---|
| `/status` | anyone | Lamp levels on Ethereum, each mirror's levels and age, the keeper's balance |
| `/relay` | admins (`TELEGRAM_ADMIN_IDS`) | Relay to every mirror now, except where a relay is already on its way |
| `/help` | anyone | What the bot does |

The cron posts to `TELEGRAM_ALERT_CHAT_ID`: every relay sent (a level change is called out); errors and
stale copies at most hourly; and every six hours a low keeper balance (under 0.005 ETH) or RPC endpoints that
are down. A copy is stale when it has gone eight days (the weekly heartbeat plus a day) without an update:
relays are not landing, and integrators that require a fresh copy are blocked. The webhook accepts only calls
that carry `TELEGRAM_WEBHOOK_SECRET`, compared in constant time. `GET /status` returns the same status as
JSON, cached for a minute.

## Configuration

`deployments/testnet.json` and `deployments/mainnet.json` list the lamp and the mirrors; `NETWORK`
chooses one.

**RPC endpoints.** Every RPC variable may hold several comma-separated URLs. Yours come first, then the
public endpoints listed in `src/rpc.ts` (two or three per chain), so one provider going down does not stop
the keeper; on 2026-12-18 both of Robinhood Chain's own RPCs stopped answering and the keeper carried on
through the others. On every pass the keeper checks each endpoint's chain id in parallel, reads through the
ones that pass, in order, and reports the others by host with the reason (`timed out`, `did not answer`,
`serves chain 5`). Errors and status never show full URLs, only hosts, because paths often carry API keys. The files stay empty until the contracts are deployed (deployment scripts fill them).

| Name | Kind | Purpose |
|---|---|---|
| `NETWORK` | var | `testnet` or `mainnet` |
| `L1_RPC_URL` | var or secret | Ethereum or Sepolia RPCs, comma-separated; tried before `ETH_RPC_URL` or `SEPOLIA_RPC_URL`, then the public endpoints |
| one per mirror, named by its `rpcEnv` | var or secret | L2 RPCs, for example `ARBITRUM_RPC_URL`, comma-separated; the public endpoints follow |
| `KEEPER_PRIVATE_KEY` | secret | Hot wallet that pays relay fees. Hold only gas money in it. Without it the keeper is read-only |
| `TELEGRAM_BOT_TOKEN` | secret | From BotFather |
| `TELEGRAM_WEBHOOK_SECRET` | secret | Random string, `A-Z a-z 0-9 _ -` |
| `TELEGRAM_ALERT_CHAT_ID` | var | Chat or channel for alerts |
| `TELEGRAM_ADMIN_IDS` | var | Comma-separated Telegram user ids allowed to `/relay` |
| `TELEGRAM_BOT_NAME` | var | Bot username, so `/status@OtherBot` in a group is ignored |

Set secrets with `bunx wrangler secret put <NAME>` from this folder. Never commit them or paste them into a
chat.

## Run it yourself

```sh
bun run --cwd keeper status                 # read-only
bun run --cwd keeper relay -- --dry-run     # price the relays without sending
bun run --cwd keeper relay                  # relay where needed (needs KEEPER_PRIVATE_KEY)
bun run --cwd keeper relay -- --force       # relay to every mirror without a relay on its way
bun src/cli.ts status --deployment my.json  # any deployment file
```

The `status` and `relay` scripts load `../.env`.

## Setting up the bot

1. Create the bot with @BotFather and put its token in `.env` as `TELEGRAM_BOT_TOKEN=`.
2. Send the bot a message from your own account; optionally add it to an alert group and post there.
3. `bun run --cwd keeper setup-bot` fills `TELEGRAM_BOT_NAME`, `TELEGRAM_ADMIN_IDS`, `TELEGRAM_ALERT_CHAT_ID`
   and a random `TELEGRAM_WEBHOOK_SECRET` in `.env`. It prints the ids, never the token or the secret.

## Deploying the Worker

After the contracts are deployed and the deployment file is filled:

```sh
cd keeper
bunx wrangler secret put KEEPER_PRIVATE_KEY
bunx wrangler secret put TELEGRAM_BOT_TOKEN
bunx wrangler secret put TELEGRAM_WEBHOOK_SECRET
bunx wrangler deploy
TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=... bun scripts/set-webhook.ts https://davy-keeper.<subdomain>.workers.dev
```

## Tests

```sh
bun run --cwd keeper test      # decisions, fees, commands, webhook auth, alerts, worker routes
bun run --cwd keeper test:e2e  # real relay transactions on anvil (needs anvil and forge build)
```

The end-to-end test deploys a settable lamp, a mock Inbox that checks the ticket value the way Nitro does,
the relay and the mirror, then drives the keeper through a first heartbeat, a level change, a ticket that
never lands, a weekly heartbeat and a manual relay, delivering each ticket from the relay's alias. A second
scenario runs an OP Stack target: a mock L1 messenger records the message, and a mock L2 messenger at the
real predeploy address delivers it with the relay as cross-domain sender.

## Known limits

- A cron pass and an admin `/relay` running at the same moment can both send a ticket. The mirror ignores
  the duplicate; the cost is one extra ticket.
- The heartbeat is weekly. A protocol that requires freshness should allow somewhat more than a week in
  `isFresh`, or run its own relay more often.

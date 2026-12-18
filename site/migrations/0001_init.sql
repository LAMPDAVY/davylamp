-- Mainnet waitlist: one email each, told once when mainnet is live (and the audit report).
CREATE TABLE waitlist (
  email TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  ip_hash TEXT
);

-- Integrators, sponsors, reviewers and protocols that want their own check.
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  project TEXT NOT NULL,
  contact TEXT NOT NULL,
  chain TEXT,
  message TEXT,
  ip_hash TEXT
);
CREATE INDEX contacts_ip ON contacts (ip_hash, created_at);
CREATE INDEX waitlist_ip ON waitlist (ip_hash, created_at);

-- Senders of relay transactions on Sepolia, scanned from the relays' Relayed events, because public RPCs
-- prune old logs and cannot answer "has this address ever relayed" from the browser.
CREATE TABLE relays (
  tx_hash TEXT PRIMARY KEY,
  sender TEXT NOT NULL,
  block INTEGER NOT NULL,
  relay TEXT NOT NULL
);
CREATE INDEX relays_sender ON relays (sender);

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

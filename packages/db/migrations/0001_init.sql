-- CostImplodeAI Platinum — D1 schema v1
-- All timestamps are Unix milliseconds unless noted. Booleans are 0/1.
-- No prompt or answer text is stored in any table.

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  status TEXT NOT NULL DEFAULT 'active',
  public_stats_enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace ON api_keys(workspace_id);

CREATE TABLE IF NOT EXISTS provider_credentials (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('native1api', 'cometapi')),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  wrapped_dek TEXT NOT NULL,
  dek_iv TEXT NOT NULL,
  kek_version INTEGER NOT NULL DEFAULT 1,
  key_hint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'failed' CHECK (status IN ('verified', 'failed')),
  verified_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, provider)
);

CREATE TABLE IF NOT EXISTS provider_catalog (
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  input_usd_per_mtok REAL,
  output_usd_per_mtok REAL,
  cached_input_usd_per_mtok REAL,
  context_window INTEGER,
  max_output INTEGER,
  capabilities TEXT NOT NULL,
  cliffs TEXT,
  non_sla INTEGER NOT NULL DEFAULT 0,
  raw TEXT,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (provider, model_id)
);

CREATE TABLE IF NOT EXISTS request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  requested_model TEXT NOT NULL,
  tier TEXT,
  baseline_model TEXT,
  final_provider TEXT,
  final_model TEXT,
  lane TEXT,
  outcome TEXT NOT NULL,
  status_code INTEGER,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  baseline_usd REAL NOT NULL DEFAULT 0,
  saved_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  attempts TEXT NOT NULL,
  failover INTEGER NOT NULL DEFAULT 0,
  failover_reason TEXT,
  cache_tier INTEGER NOT NULL DEFAULT 0,
  cache_hit INTEGER NOT NULL DEFAULT 0,
  tokens_saved INTEGER NOT NULL DEFAULT 0,
  is_public INTEGER NOT NULL DEFAULT 0,
  meta TEXT,
  colo TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_workspace_ts ON request_events(workspace_id, ts);
CREATE INDEX IF NOT EXISTS idx_events_public_ts ON request_events(is_public, ts);
CREATE INDEX IF NOT EXISTS idx_events_ts ON request_events(ts);

-- hour_ts = Unix seconds at the start of the UTC hour.
-- workspace_id = '' for scope 'global'.
CREATE TABLE IF NOT EXISTS rollups_hourly (
  hour_ts INTEGER NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
  workspace_id TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  failovers INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  baseline_usd REAL NOT NULL DEFAULT 0,
  saved_usd REAL NOT NULL DEFAULT 0,
  cache_hits_l1 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l2 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l3 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour_ts, scope, workspace_id)
);

-- day = UTC date 'YYYY-MM-DD'. workspace_id = '' for scope 'global'.
CREATE TABLE IF NOT EXISTS rollups_daily (
  day TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'workspace')),
  workspace_id TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  failovers INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  baseline_usd REAL NOT NULL DEFAULT 0,
  saved_usd REAL NOT NULL DEFAULT 0,
  cache_hits_l1 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l2 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l3 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, scope, workspace_id)
);

-- One row (id = 1), built only from events with is_public = 1.
-- best_/worst_saved_pct are percentages rounded to 2 decimals (negative allowed).
CREATE TABLE IF NOT EXISTS public_stats (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  requests INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  failovers INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  baseline_usd REAL NOT NULL DEFAULT 0,
  saved_usd REAL NOT NULL DEFAULT 0,
  cache_hits_l1 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l2 INTEGER NOT NULL DEFAULT 0,
  cache_hits_l3 INTEGER NOT NULL DEFAULT 0,
  best_saved_usd REAL,
  best_saved_pct REAL,
  best_request_id TEXT,
  worst_saved_usd REAL,
  worst_saved_pct REAL,
  worst_request_id TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);

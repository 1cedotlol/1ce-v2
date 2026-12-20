-- T168: 1CE MCP connector for Claude and ChatGPT. OAuth clients (registered
-- dynamically), one-use PKCE authorization codes, account connections, short
-- access tokens, rotating refresh tokens and the account's connector activity.
-- Only SHA-256 hashes of codes and tokens are stored. Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS account_mcp_clients (
 client_id TEXT PRIMARY KEY CHECK(client_id ~ '^mcp_c_[A-Za-z0-9_-]{43}$'),
 client_name TEXT NOT NULL CHECK(char_length(client_name) BETWEEN 1 AND 120),
 redirect_uris JSONB NOT NULL CHECK(jsonb_typeof(redirect_uris) = 'array'),
 token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none'
  CHECK(token_endpoint_auth_method IN ('none','client_secret_post','client_secret_basic')),
 secret_hash TEXT CHECK(secret_hash IS NULL OR secret_hash ~ '^[a-f0-9]{64}$'),
 grant_types JSONB NOT NULL DEFAULT '["authorization_code","refresh_token"]'::jsonb,
 scope TEXT NOT NULL DEFAULT 'read' CHECK(scope IN ('read','read_write')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_mcp_authorization_codes (
 code_hash TEXT PRIMARY KEY CHECK(code_hash ~ '^[a-f0-9]{64}$'),
 client_id TEXT NOT NULL REFERENCES account_mcp_clients(client_id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 redirect_uri TEXT NOT NULL,
 scope TEXT NOT NULL CHECK(scope IN ('read','read_write')),
 code_challenge TEXT NOT NULL CHECK(code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
 resource TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL,
 consumed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_mcp_authorization_codes_user_idx ON account_mcp_authorization_codes(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS account_mcp_connections (
 id UUID PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 client_id TEXT NOT NULL REFERENCES account_mcp_clients(client_id) ON DELETE CASCADE,
 app_name TEXT NOT NULL CHECK(char_length(app_name) BETWEEN 1 AND 120),
 scope TEXT NOT NULL CHECK(scope IN ('read','read_write')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS account_mcp_connections_user_idx ON account_mcp_connections(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS account_mcp_access_tokens (
 token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 connection_id UUID NOT NULL REFERENCES account_mcp_connections(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_mcp_access_tokens_connection_idx ON account_mcp_access_tokens(connection_id,expires_at);

CREATE TABLE IF NOT EXISTS account_mcp_refresh_tokens (
 token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 connection_id UUID NOT NULL REFERENCES account_mcp_connections(id) ON DELETE CASCADE,
 expires_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 consumed_at TIMESTAMPTZ,
 replaced_by_hash TEXT CHECK(replaced_by_hash IS NULL OR replaced_by_hash ~ '^[a-f0-9]{64}$')
);
CREATE INDEX IF NOT EXISTS account_mcp_refresh_tokens_connection_idx ON account_mcp_refresh_tokens(connection_id,expires_at);

CREATE TABLE IF NOT EXISTS account_mcp_activity (
 id BIGSERIAL PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 connection_id UUID REFERENCES account_mcp_connections(id) ON DELETE SET NULL,
 app_name TEXT NOT NULL CHECK(char_length(app_name) BETWEEN 1 AND 120),
 tool TEXT NOT NULL,
 summary TEXT NOT NULL,
 item_count INTEGER NOT NULL DEFAULT 0 CHECK(item_count >= 0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_mcp_activity_user_idx ON account_mcp_activity(user_id,created_at DESC);
COMMIT;

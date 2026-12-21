-- T169: a connected app (Claude, ChatGPT) asks 1CE Desktop to export FL Studio
-- projects with its hidden export and upload them to the library.
--  account_desktop_agents    one row per signed-in Desktop session: online when it
--                            polled in the last 90 s; accepts_exports is the Desktop's own switch
--  account_desktop_projects  the projects that Desktop can export: an opaque key chosen
--                            by the Desktop, the name and folder name; never a local path
--  account_desktop_jobs      the requests and what each one uploaded
-- Additive and idempotent.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS account_desktop_agents (
 session_id UUID PRIMARY KEY REFERENCES account_desktop_sessions(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 accepts_exports BOOLEAN NOT NULL DEFAULT false,
 app_version TEXT CHECK(app_version IS NULL OR char_length(app_version) BETWEEN 1 AND 40),
 projects_updated_at TIMESTAMPTZ,
 last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_desktop_agents_user_idx ON account_desktop_agents(user_id,last_seen_at DESC);

CREATE TABLE IF NOT EXISTS account_desktop_projects (
 session_id UUID NOT NULL REFERENCES account_desktop_sessions(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 project_key TEXT NOT NULL CHECK(project_key ~ '^[A-Za-z0-9_-]{8,64}$'),
 name TEXT NOT NULL CHECK(char_length(name) BETWEEN 1 AND 180),
 folder_name TEXT CHECK(folder_name IS NULL OR char_length(folder_name) BETWEEN 1 AND 180),
 bpm NUMERIC(6,2) CHECK(bpm IS NULL OR (bpm > 0 AND bpm < 1000)),
 modified_at TIMESTAMPTZ,
 has_audio BOOLEAN NOT NULL DEFAULT false,
 PRIMARY KEY(session_id,project_key)
);
CREATE INDEX IF NOT EXISTS account_desktop_projects_user_idx ON account_desktop_projects(user_id);

CREATE TABLE IF NOT EXISTS account_desktop_jobs (
 id UUID PRIMARY KEY,
 user_id INTEGER NOT NULL REFERENCES account_users(id) ON DELETE CASCADE,
 session_id UUID NOT NULL REFERENCES account_desktop_sessions(id) ON DELETE CASCADE,
 connection_id UUID REFERENCES account_mcp_connections(id) ON DELETE SET NULL,
 app_name TEXT NOT NULL CHECK(char_length(app_name) BETWEEN 1 AND 120),
 kind TEXT NOT NULL DEFAULT 'export_upload' CHECK(kind IN ('export_upload')),
 projects JSONB NOT NULL CHECK(jsonb_typeof(projects) = 'array'),
 format TEXT CHECK(format IS NULL OR format IN ('wav','mp3','both')),
 stems BOOLEAN,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed','cancelled','expired')),
 cancel_requested BOOLEAN NOT NULL DEFAULT false,
 stage TEXT,
 message TEXT,
 done_count INTEGER NOT NULL DEFAULT 0 CHECK(done_count >= 0),
 total_count INTEGER NOT NULL DEFAULT 0 CHECK(total_count >= 0),
 results JSONB NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(results) = 'array'),
 error TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 claimed_at TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS account_desktop_jobs_user_idx ON account_desktop_jobs(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS account_desktop_jobs_queue_idx ON account_desktop_jobs(session_id,created_at) WHERE status = 'queued';
COMMIT;

CREATE TABLE projects (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  allowed_origins TEXT NOT NULL CHECK(json_valid(allowed_origins)),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata)),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
  signup_count INTEGER NOT NULL DEFAULT 0 CHECK(signup_count >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE subscribers (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL REFERENCES projects(slug) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  name TEXT,
  metadata TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata)),
  source TEXT,
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(project, email)
);
CREATE INDEX subscribers_project_created ON subscribers(project, created_at DESC, id DESC);
CREATE INDEX subscribers_created ON subscribers(created_at DESC, id DESC);
CREATE INDEX subscribers_project_source ON subscribers(project, source, created_at DESC, id DESC);
CREATE TRIGGER subscribers_insert AFTER INSERT ON subscribers BEGIN
  UPDATE projects SET signup_count = signup_count + 1 WHERE slug = NEW.project;
END;
CREATE TRIGGER subscribers_delete AFTER DELETE ON subscribers BEGIN
  UPDATE projects SET signup_count = signup_count - 1 WHERE slug = OLD.project;
END;
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX rate_limits_expiry ON rate_limits(expires_at);
CREATE TABLE captcha_tokens (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX captcha_tokens_expiry ON captcha_tokens(expires_at);

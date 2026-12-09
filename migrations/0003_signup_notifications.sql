CREATE TABLE signup_notifications (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT UNIQUE REFERENCES subscribers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at TEXT
);
CREATE INDEX signup_notifications_due ON signup_notifications(status, next_attempt_at, lease_until);
CREATE INDEX signup_notifications_sent ON signup_notifications(status, sent_at);

CREATE TABLE IF NOT EXISTS task_link_preview_cache (
    cache_key TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    preview_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_link_preview_cache_expiry ON task_link_preview_cache(expires_at);

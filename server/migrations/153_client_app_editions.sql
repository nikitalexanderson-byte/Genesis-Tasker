ALTER TABLE android_client_reports ADD COLUMN app_edition TEXT
    CHECK (app_edition IN ('aurora', 'sunna', 'tasker'));

CREATE TABLE web_client_editions (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_edition TEXT NOT NULL CHECK (app_edition IN ('aurora', 'sunna', 'tasker')),
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (user_id, app_edition)
);

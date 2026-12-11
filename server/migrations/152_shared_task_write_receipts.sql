-- Technical acknowledgements for a writing member with mixed storage modes.
-- No task snapshot, title, URL or unkeyed content digest is retained here.
CREATE TABLE shared_task_write_receipts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    accepted_revision INTEGER NOT NULL CHECK(accepted_revision > 0),
    payload_mac TEXT NOT NULL CHECK(length(payload_mac) = 64),
    PRIMARY KEY (user_id, request_id)
) WITHOUT ROWID;

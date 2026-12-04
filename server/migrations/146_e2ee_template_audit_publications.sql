-- Exact signed references for protected historical events. The encrypted
-- baseline event and every accepted replacement retain their original bytes.
CREATE TABLE e2ee_template_audit_publications (
    scope_id TEXT NOT NULL REFERENCES e2ee_scopes(scope_id) ON DELETE CASCADE,
    generation INTEGER NOT NULL,
    template_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 2),
    replacement_json TEXT NOT NULL,
    PRIMARY KEY (scope_id, generation, template_id, event_id, revision)
);

CREATE TABLE e2ee_reviewed_template_leases (
    scope_id TEXT PRIMARY KEY REFERENCES e2ee_migrations(scope_id) ON DELETE CASCADE,
    migration_id TEXT NOT NULL,
    review_hash TEXT NOT NULL,
    checkpoint_hash TEXT NOT NULL,
    directory_revision INTEGER NOT NULL,
    sources_json TEXT NOT NULL
);

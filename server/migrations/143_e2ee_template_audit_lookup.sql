-- Migration leases repeatedly check only template events, even in projects
-- with a large ordinary task history.
CREATE INDEX IF NOT EXISTS shared_audit_events_template_scope
    ON shared_audit_events(project_id, action, object_id)
    WHERE action GLOB 'template.*';

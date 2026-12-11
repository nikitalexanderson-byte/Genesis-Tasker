-- Pre-150 cache keys are one-way hashes with no owner column. These optional
-- derivatives can be discarded without changing any task or attachment.
DELETE FROM task_link_preview_cache;
ALTER TABLE task_link_preview_cache ADD COLUMN owner_id TEXT REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX task_link_preview_cache_owner ON task_link_preview_cache(owner_id);

CREATE TRIGGER task_link_preview_personal_cutover
AFTER UPDATE OF state ON e2ee_scopes
WHEN NEW.kind = 'personal' AND NEW.state IN ('active', 'retirement')
BEGIN
    DELETE FROM task_link_preview_cache WHERE owner_id = NEW.resource_id;
END;

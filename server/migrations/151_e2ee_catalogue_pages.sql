-- This index contains only technical counts, byte lengths and a derived digest.
-- Every change to a head invalidates the digest inside its writer transaction.
CREATE TABLE e2ee_catalogue_usage (
    scope_id TEXT NOT NULL REFERENCES e2ee_scopes(scope_id) ON DELETE CASCADE,
    generation INTEGER NOT NULL,
    object_count INTEGER NOT NULL CHECK(object_count >= 0),
    envelope_bytes INTEGER NOT NULL CHECK(envelope_bytes >= 0),
    manifest_hash TEXT,
    PRIMARY KEY (scope_id, generation)
);

INSERT INTO e2ee_catalogue_usage (scope_id,generation,object_count,envelope_bytes)
SELECT scope_id,generation,COUNT(*),SUM(LENGTH(CAST(envelope AS BLOB)))
FROM e2ee_objects GROUP BY scope_id,generation;

CREATE TRIGGER e2ee_catalogue_insert AFTER INSERT ON e2ee_objects BEGIN
    INSERT INTO e2ee_catalogue_usage VALUES(NEW.scope_id,NEW.generation,1,LENGTH(CAST(NEW.envelope AS BLOB)),NULL)
    ON CONFLICT(scope_id,generation) DO UPDATE SET object_count=object_count+1,
        envelope_bytes=envelope_bytes+excluded.envelope_bytes,manifest_hash=NULL;
END;
CREATE TRIGGER e2ee_catalogue_update AFTER UPDATE OF revision,envelope,payload_hash ON e2ee_objects BEGIN
    UPDATE e2ee_catalogue_usage SET envelope_bytes=envelope_bytes+
        LENGTH(CAST(NEW.envelope AS BLOB))-LENGTH(CAST(OLD.envelope AS BLOB)),manifest_hash=NULL
        WHERE scope_id=OLD.scope_id AND generation=OLD.generation;
END;
CREATE TRIGGER e2ee_catalogue_identity BEFORE UPDATE OF scope_id,generation,domain,object_id ON e2ee_objects
WHEN NEW.scope_id<>OLD.scope_id OR NEW.generation<>OLD.generation OR NEW.domain<>OLD.domain OR NEW.object_id<>OLD.object_id
BEGIN SELECT RAISE(ABORT,'E2EE_OBJECT_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER e2ee_catalogue_delete AFTER DELETE ON e2ee_objects BEGIN
    UPDATE e2ee_catalogue_usage SET object_count=object_count-1,
        envelope_bytes=envelope_bytes-LENGTH(CAST(OLD.envelope AS BLOB)),manifest_hash=NULL
        WHERE scope_id=OLD.scope_id AND generation=OLD.generation;
END;

-- The existing v1 JSON remains authoritative for older sealed snapshots.
-- Larger rotations store immutable metadata pages, never moving ciphertext.
CREATE TABLE e2ee_retired_manifest_pages (
    scope_id TEXT NOT NULL,
    crypto_epoch INTEGER NOT NULL,
    page_index INTEGER NOT NULL CHECK(page_index >= 0),
    heads_json TEXT NOT NULL,
    PRIMARY KEY(scope_id,crypto_epoch,page_index),
    FOREIGN KEY(scope_id,crypto_epoch) REFERENCES e2ee_retired_manifests(scope_id,crypto_epoch) ON DELETE CASCADE
);

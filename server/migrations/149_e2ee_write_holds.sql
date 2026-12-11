-- An operator installs a hold under the same SQLite writer lock as a signed
-- command. Replaying a committed command or reading its receipt is read-only.
CREATE TABLE e2ee_scope_write_holds (
    scope_id TEXT PRIMARY KEY NOT NULL REFERENCES e2ee_scopes(scope_id) ON DELETE CASCADE
);

-- A recovery incident also covers scopes subsequently proposed with the key.
-- Public key, never the recovery secret or private key material.
CREATE TABLE e2ee_recovery_write_holds (
    recovery_signing_key TEXT NOT NULL,
    recovery_receiving_key TEXT NOT NULL,
    PRIMARY KEY (recovery_signing_key,recovery_receiving_key)
);
CREATE INDEX e2ee_hold_receiving ON e2ee_recovery_write_holds(recovery_receiving_key);

CREATE VIEW e2ee_held_scopes AS
SELECT scope_id FROM e2ee_scope_write_holds
UNION ALL
SELECT s.scope_id FROM e2ee_scopes s JOIN e2ee_recovery_write_holds r
    ON r.recovery_signing_key = s.recovery_signing_key OR r.recovery_receiving_key = s.recovery_receiving_key;

CREATE TRIGGER e2ee_hold_bootstrap BEFORE INSERT ON e2ee_scopes
WHEN EXISTS (SELECT 1 FROM e2ee_recovery_write_holds WHERE recovery_signing_key = NEW.recovery_signing_key
    OR recovery_receiving_key = NEW.recovery_receiving_key)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_command BEFORE INSERT ON e2ee_receipts
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_object BEFORE INSERT ON e2ee_objects
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_directory BEFORE INSERT ON e2ee_events
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_product_history BEFORE INSERT ON e2ee_product_history
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_template_publication BEFORE INSERT ON e2ee_template_audit_publications
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

CREATE TRIGGER e2ee_hold_aurora_reference BEFORE INSERT ON e2ee_aurora_results
WHEN EXISTS (SELECT 1 FROM e2ee_held_scopes WHERE scope_id = NEW.scope_id)
BEGIN SELECT RAISE(ABORT, 'E2EE_SCOPE_WRITES_PAUSED'); END;

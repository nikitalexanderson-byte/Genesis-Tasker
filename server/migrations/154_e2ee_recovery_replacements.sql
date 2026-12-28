ALTER TABLE e2ee_scopes ADD COLUMN recovery_replaced_at_revision INTEGER NOT NULL DEFAULT 0
  CHECK(recovery_replaced_at_revision >= 0 AND recovery_replaced_at_revision <= directory_revision);

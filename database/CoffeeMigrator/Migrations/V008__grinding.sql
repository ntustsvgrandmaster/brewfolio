-- Stop application writes during migration. Keep original floats for recovery.
ALTER TABLE brews CHANGE COLUMN grind legacy_grind FLOAT DEFAULT NULL;
ALTER TABLE brews ADD COLUMN grind VARCHAR(48);
UPDATE brews SET grind = CAST(legacy_grind AS CHAR) WHERE legacy_grind IS NOT NULL AND grind IS NULL;
ALTER TABLE brews ADD COLUMN grinding TEXT;
ALTER TABLE myBeans ADD COLUMN details TEXT;
ALTER TABLE users ADD COLUMN grinders TEXT;

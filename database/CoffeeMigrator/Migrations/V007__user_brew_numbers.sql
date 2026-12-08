-- Run with application writes stopped. Never renumber existing non-null numbers.
ALTER TABLE users ADD COLUMN next_brew_number INT NOT NULL DEFAULT 1;
ALTER TABLE brews ADD COLUMN display_number INT DEFAULT NULL;

-- Unclaimed legacy rows are reserved for initial administrator 1, matching bootstrap-admin.
UPDATE brews b
JOIN (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY COALESCE(owner_id, 1) ORDER BY id) AS sequence_number
  FROM brews
) numbered ON numbered.id = b.id
SET b.display_number = numbered.sequence_number
WHERE b.display_number IS NULL;

UPDATE users u
LEFT JOIN (
  SELECT COALESCE(owner_id, 1) AS owner_id, MAX(display_number) AS last_number
  FROM brews GROUP BY COALESCE(owner_id, 1)
) numbered ON numbered.owner_id = u.id
SET u.next_brew_number = GREATEST(u.next_brew_number, COALESCE(numbered.last_number, 0) + 1);

ALTER TABLE brews ADD UNIQUE KEY uq_brews_owner_number (owner_id, display_number);

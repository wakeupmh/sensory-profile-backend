-- How a goal is followed. 'number' keeps the original baseline → target
-- measure; 'support' follows the level of help the child needs, from
-- 0 (full help) to 4 (on their own), which is how families and therapists
-- usually describe progress. Existing goals stay 'number'.
ALTER TABLE goals
  ADD COLUMN IF NOT EXISTS measure VARCHAR(20) NOT NULL DEFAULT 'number'
  CHECK (measure IN ('number', 'support'));

-- Printer names without stray spaces (review follow-up on PR #76). The unique index from 0021
-- already compares trimmed names, so this cannot collide; it stops a name such as "Dapur " from
-- printing with its space on kitchen tickets. Both save paths trim new names.
UPDATE printers SET name = btrim(name) WHERE name <> btrim(name);

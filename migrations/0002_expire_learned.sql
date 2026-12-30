-- The week each route was last learned, so old ones can expire.
ALTER TABLE learned ADD COLUMN week INTEGER NOT NULL DEFAULT 0;
UPDATE learned SET week = unixepoch() / 604800;
-- Routes now need at least 3 games. Fewer could point to a single player.
DELETE FROM learned WHERE games < 3;

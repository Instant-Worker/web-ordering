-- An animated dish photo keeps a still first frame next to it, so Servana Order can show a
-- photo that does not move to guests who ask for reduced motion (ADR-013).
ALTER TABLE dish_images
  ADD COLUMN is_animated boolean NOT NULL DEFAULT false,
  ADD COLUMN still_url   text,
  ADD CONSTRAINT dish_images_still_only_animated CHECK (is_animated OR still_url IS NULL);

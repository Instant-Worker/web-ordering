-- Length of one loop of an animated dish photo, so Servana Order can put it back to its still frame
-- after a few loops (WCAG 2.2.2, ORD2-12b). NULL for files uploaded before this column: guests assume 5 s.
ALTER TABLE dish_images
  ADD COLUMN duration_ms integer,
  ADD CONSTRAINT dish_images_duration_only_animated CHECK (duration_ms IS NULL OR (is_animated AND duration_ms > 0));

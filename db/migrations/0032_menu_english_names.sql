-- Optional English menu content for guests who switch Servana Order to EN (issue #108, ADR-042).
-- Null means "no English": guests then see the Indonesian field. The Indonesian name stays the
-- canonical one for orders, receipts, Counter and the ESB push. A customization option shows its
-- child dish's name, so dishes.name_en also covers option names.
-- Additive and nullable, so the previous app version keeps working while this one deploys.
ALTER TABLE dishes
  ADD COLUMN name_en text CONSTRAINT dishes_name_en_len CHECK (char_length(name_en) BETWEEN 1 AND 120),
  ADD COLUMN description_en text CONSTRAINT dishes_description_en_len CHECK (char_length(description_en) BETWEEN 1 AND 1000);

ALTER TABLE categories
  ADD COLUMN name_en text CONSTRAINT categories_name_en_len CHECK (char_length(name_en) BETWEEN 1 AND 120);

ALTER TABLE customization_groups
  ADD COLUMN name_en text CONSTRAINT customization_groups_name_en_len CHECK (char_length(name_en) BETWEEN 1 AND 120);

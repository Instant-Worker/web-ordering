-- Optional English menu content for guests who switch Servana Order to EN (issue #108, ADR-042).
-- Null means "no English": guests then see the Indonesian field. The Indonesian name stays the
-- canonical one for orders, receipts, Counter and the ESB push. A customization option shows its
-- child dish's name, so dishes.name_en also covers option names.
-- Additive and nullable, so the previous app version keeps working while this one deploys.
-- The checks hold the Studio limits and refuse blank or padded text, which guests would otherwise
-- get as an empty English name (Studio trims before saving, so it never writes either).
ALTER TABLE dishes
  ADD COLUMN name_en text CONSTRAINT dishes_name_en_len
    CHECK (char_length(name_en) BETWEEN 1 AND 120 AND name_en = btrim(name_en)),
  ADD COLUMN description_en text CONSTRAINT dishes_description_en_len
    CHECK (char_length(description_en) BETWEEN 1 AND 1000 AND description_en = btrim(description_en));

ALTER TABLE categories
  ADD COLUMN name_en text CONSTRAINT categories_name_en_len
    CHECK (char_length(name_en) BETWEEN 1 AND 120 AND name_en = btrim(name_en));

ALTER TABLE customization_groups
  ADD COLUMN name_en text CONSTRAINT customization_groups_name_en_len
    CHECK (char_length(name_en) BETWEEN 1 AND 120 AND name_en = btrim(name_en));

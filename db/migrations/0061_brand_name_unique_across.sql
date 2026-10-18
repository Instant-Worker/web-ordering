-- No two of a merchant's brands may show the same name (ADR-049, #146).
-- brands_merchant_name (0040) keeps the extra brands apart, but the main brand lives in merchant_brand,
-- one row per merchant, so no index can compare it with the rows of brands. Two staff saving at the same
-- moment (renaming the main brand, adding a brand) both passed the check in src/server/brand/brand.ts and
-- both committed. These triggers make the database refuse it too, under the same per-merchant advisory
-- lock the service takes, so the second writer waits and then sees the first one's name.
--
-- The main brand shows the merchant's name when its own brand_name is NULL; that is the name compared.
-- A name is checked only when it is written or changed, so a duplicate saved before this migration does
-- not block an unrelated save (a colour, a logo) and nothing existing is renamed (principle D9). Staff
-- clear such a duplicate by renaming one of the two, which is then checked.

CREATE FUNCTION brand_name_taken_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  shown text;
  taken boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND lower(btrim(coalesce(NEW.brand_name, ''))) = lower(btrim(coalesce(OLD.brand_name, ''))) THEN
    RETURN NEW;
  END IF;
  -- The main brand's row created empty on first use (src/server/brand/brand.ts lockBrand, on every save
  -- of the main brand) shows the merchant name, as the merchant did before the row existed: nothing new.
  IF TG_TABLE_NAME = 'merchant_brand' AND TG_OP = 'INSERT' AND NEW.brand_name IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brand_names:' || NEW.merchant_id::text, 0));

  IF TG_TABLE_NAME = 'brands' THEN
    -- The main brand's shown name, whether or not its merchant_brand row exists yet.
    SELECT lower(btrim(coalesce(mb.brand_name, m.name))) = lower(btrim(NEW.brand_name)) INTO taken
      FROM merchants m
      LEFT JOIN merchant_brand mb ON mb.merchant_id = m.id
     WHERE m.id = NEW.merchant_id;
  ELSE
    shown := coalesce(NEW.brand_name, (SELECT name FROM merchants WHERE id = NEW.merchant_id));
    SELECT EXISTS (
      SELECT 1 FROM brands b
       WHERE b.merchant_id = NEW.merchant_id
         AND lower(btrim(b.brand_name)) = lower(btrim(shown))
    ) INTO taken;
  END IF;

  IF coalesce(taken, false) THEN
    RAISE EXCEPTION 'brand name % is already used by another brand of merchant %', coalesce(NEW.brand_name, shown), NEW.merchant_id
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'brand_name_taken';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER brands_name_taken BEFORE INSERT OR UPDATE OF brand_name ON brands
  FOR EACH ROW EXECUTE FUNCTION brand_name_taken_check();

CREATE TRIGGER merchant_brand_name_taken BEFORE INSERT OR UPDATE OF brand_name ON merchant_brand
  FOR EACH ROW EXECUTE FUNCTION brand_name_taken_check();

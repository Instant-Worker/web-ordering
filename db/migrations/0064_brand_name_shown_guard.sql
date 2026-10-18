-- Review of #287: the "only a changed name is checked" guard of 0061 compared the raw brand_name, but the
-- main brand shows the merchant's name when its own is NULL. Clearing a custom main-brand name equal to the
-- merchant name changed nothing a guest sees, yet the trigger treated it as a rename and refused it when a
-- duplicate from before 0061 existed. The guard now compares the shown names, like saveBrand does
-- (src/server/brand/brand.ts: shownName against shownBefore). Keep the two rules the same.
-- Replaces the function only; the triggers of 0061 keep calling it.

CREATE OR REPLACE FUNCTION brand_name_taken_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  merchant_name text;
  shown text;
  shown_before text;
  taken boolean;
BEGIN
  IF TG_TABLE_NAME = 'merchant_brand' THEN
    SELECT name INTO merchant_name FROM merchants WHERE id = NEW.merchant_id;
    shown := coalesce(NEW.brand_name, merchant_name);
    -- The main brand's row created empty on first use shows the merchant name, as before the row existed.
    shown_before := CASE WHEN TG_OP = 'UPDATE' THEN coalesce(OLD.brand_name, merchant_name) ELSE merchant_name END;
  ELSE
    shown := NEW.brand_name;
    shown_before := CASE WHEN TG_OP = 'UPDATE' THEN OLD.brand_name END;
  END IF;
  -- Only a changed shown name is checked, so a duplicate saved before 0061 blocks no other save.
  IF shown_before IS NOT NULL AND lower(btrim(shown)) = lower(btrim(shown_before)) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brand_names:' || NEW.merchant_id::text, 0));

  IF TG_TABLE_NAME = 'brands' THEN
    SELECT lower(btrim(coalesce(mb.brand_name, m.name))) = lower(btrim(NEW.brand_name)) INTO taken
      FROM merchants m
      LEFT JOIN merchant_brand mb ON mb.merchant_id = m.id
     WHERE m.id = NEW.merchant_id;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM brands b
       WHERE b.merchant_id = NEW.merchant_id
         AND lower(btrim(b.brand_name)) = lower(btrim(shown))
    ) INTO taken;
  END IF;

  IF coalesce(taken, false) THEN
    RAISE EXCEPTION 'brand name % is already used by another brand of merchant %', shown, NEW.merchant_id
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'brand_name_taken';
  END IF;
  RETURN NEW;
END $$;

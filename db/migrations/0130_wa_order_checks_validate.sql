-- Validates the checks 0129 widened. The widened lists only admit more values, so no existing row fails.
ALTER TABLE orders VALIDATE CONSTRAINT orders_source_check;
ALTER TABLE orders VALIDATE CONSTRAINT orders_customer_phone_origin_check;

-- The merchant refund list (GET /v1/refunds, Studio's manual refund queue and history) filters by merchant and pages by created_at.
CREATE INDEX refunds_merchant_created ON refunds (merchant_id, created_at, refund_id);

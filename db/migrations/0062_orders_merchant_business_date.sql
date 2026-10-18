-- Studio home's performance card reads 14 business days of one merchant's orders on every load
-- (src/server/reports/performance.ts), and the sales, orders and day-close reports filter the same way:
-- `o.merchant_id = … AND o.business_date BETWEEN …`. No index on orders led with either column, so each
-- load scanned the whole table, whatever other merchants had (#140). This index serves those reads.
-- Plain CREATE INDEX (migrations run in a transaction): it blocks writes to orders while it builds, which
-- on today's table sizes is a moment at container start.
CREATE INDEX orders_merchant_business_date ON orders (merchant_id, business_date);

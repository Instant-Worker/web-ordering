-- A guest order paid per order at the counter reaches the kitchen only once it is paid in full (#442,
-- PM decision R-ORD-5-04, amending ADR-028). Until then it is held: no kitchen ticket, no stock or
-- recipe deduction, no POS push. `kitchen_awaits_payment` marks such an order from placement until
-- Counter settles it; the settle clears it, stamps `kitchen_released_at` (the moment the items reach
-- the kitchen, from which the PIN-free correction window runs, #301) and releases it once.
--
-- Additive with a false default: every existing order, and every order the previous app version
-- places during a rolling deploy, keeps going to the kitchen as before. The partial index serves
-- Counter's and the release tick's "still waiting for payment" reads.
ALTER TABLE orders ADD COLUMN kitchen_awaits_payment boolean NOT NULL DEFAULT false;

CREATE INDEX orders_kitchen_awaits_payment ON orders (store_id) WHERE kitchen_awaits_payment;

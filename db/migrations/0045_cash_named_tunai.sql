-- Plain names for the methods taken at the counter (#154, persona test): owners and cashiers look for
-- "tunai", not "Bayar di kasir". Closed days keep the name they were closed with
-- (daily_closing_payments.display_name), so this changes only what is shown from now on.
UPDATE payment_methods SET display_name = 'Tunai' WHERE code = 'cash_at_counter';

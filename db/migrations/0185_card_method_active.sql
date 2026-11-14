-- Card is a real method behind Servana Pay now (PAY-14, #1483). It stayed inactive in 0002 until a gateway could take it.
-- Only a merchant on Servana Pay with the Card switch on is offered it: Midtrans and the demo checkout cannot take `card`, and Counter lists only cash and EDC types.
UPDATE payment_methods SET is_active = true WHERE code = 'card';

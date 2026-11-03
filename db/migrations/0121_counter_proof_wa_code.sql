-- #745 part d2: a code the guest made over WhatsApp (TUKAR, LANJUT) is a third way to prove the number at the till.
-- Added NOT VALID so it takes no long lock; 0122 validates it.
ALTER TABLE counter_member_proofs DROP CONSTRAINT counter_member_proofs_method_check;
ALTER TABLE counter_member_proofs ADD CONSTRAINT counter_member_proofs_method_check CHECK (method IN ('code', 'member_qr', 'wa_code')) NOT VALID;

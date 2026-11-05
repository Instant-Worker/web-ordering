-- Order by WhatsApp, part d1 (ADR-090, #764): the permission that opens Pengaturan > WhatsApp in Studio.
-- One permission covers the order and AI switches, the tone, the store code prefix, the staff numbers and
-- the quota card (PM ordering decision 12). Only the Owner holds it by default; other roles are not changed.

INSERT INTO permissions (code, module, description) VALUES
  ('wa_order.manage', 'crm', 'Atur order lewat WhatsApp: saklar, nada, awalan kode toko, nomor staf');

INSERT INTO role_permissions (role_id, permission_code)
SELECT r.id, 'wa_order.manage' FROM roles r
WHERE r.is_system AND r.name = 'Owner'
ON CONFLICT DO NOTHING;

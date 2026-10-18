-- A choice group put on several items stays one group to edit (ADR-056). Each item keeps its own
-- customization_groups row, as the guest menu, pricing, Counter and the ESB flattening (ADR-007)
-- already read; rows with the same shared_group_id are kept the same by Studio's menu service.
-- Null means the group is on one item only, which every existing row is.

ALTER TABLE customization_groups ADD COLUMN shared_group_id uuid;

CREATE INDEX customization_groups_shared ON customization_groups (merchant_id, shared_group_id)
  WHERE shared_group_id IS NOT NULL;

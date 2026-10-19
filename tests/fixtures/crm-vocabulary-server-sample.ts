// Fixture for tests/crm-vocabulary.test.ts: a server file with one refusal among SQL and keys.
declare class CrmError extends Error {}
declare const db: { selectFrom(table: string): { where(column: string, op: string, value: string): unknown } };

export function find(id: string, name: string) {
  db.selectFrom("crm_segments").where("channel", "=", id);
  if (!id) throw new CrmError("Segmen tidak ditemukan.");
  if (!name) throw new CrmError(`Tier ${name} sudah ada.`);
  return { tier: "member" };
}

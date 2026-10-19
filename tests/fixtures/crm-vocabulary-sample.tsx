// Fixture for tests/crm-vocabulary.test.ts: one visible retired word, and code names that are not text.
export function Sample({ tierId }: { tierId: string }) {
  return (
    <p className="tier" data-tier={tierId}>
      Jumlah member
    </p>
  );
}

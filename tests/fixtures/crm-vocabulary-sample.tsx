// Fixture for tests/crm-vocabulary.test.ts: visible retired words (text and a cell's mobile label), and code names that are not text.
export function Sample({ tierId }: { tierId: string }) {
  return (
    <>
      <p className="tier" data-tier={tierId}>
        Jumlah member
      </p>
      <td className="crm-num" data-label="Order">
        3
      </td>
    </>
  );
}

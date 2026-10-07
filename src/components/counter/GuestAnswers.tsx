/** The guest's answers to the order form (ADR-038), as saved on the order: where a room-service order goes. */
export function GuestAnswers({ answers }: { answers: readonly { label: string; value: string }[] | undefined }) {
  if (!answers?.length) return null;
  return (
    <section className="c-answers" aria-label="Jawaban tamu">
      <dl>
        {answers.map((answer, index) => (
          <div key={`${index}-${answer.label}`}>
            <dt>{answer.label}</dt>
            <dd>{answer.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * The card of an empty list. The line under the title invites an action, so only someone who can take
 * it reads it: a manager limited to reading gets the plain title (#627).
 */
export function EmptyCard({ title, invite, canAct, className = "" }: { title: string; invite: string; canAct: boolean; className?: string }) {
  return (
    <section className={`crm-card crm-empty ${className}`.trim()}>
      <strong>{title}</strong>
      {canAct ? <span>{invite}</span> : null}
    </section>
  );
}

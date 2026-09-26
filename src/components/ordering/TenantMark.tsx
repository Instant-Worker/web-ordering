export function TenantMark({ name, compact = false }: { name: string; compact?: boolean }) {
  return (
    <div className={compact ? "tenant-mark tenant-mark--compact" : "tenant-mark"} aria-label={name}>
      <span className="tenant-mark__icon" aria-hidden="true">
        <svg viewBox="0 0 64 64" role="presentation">
          <path d="M16 45V18l16 22V18l16 27" />
          <path className="tenant-mark__steam" d="M22 13c3-4 7-4 10 0 3 4 7 4 10 0" />
          <circle cx="49" cy="17" r="3" />
        </svg>
      </span>
      <span className="tenant-mark__word">NOSTRO</span>
    </div>
  );
}

/**
 * The merchant's mark: its uploaded logo, else the first letter of its name in the brand colour.
 * The drawn Nostro mark is only for the static fixture tenant, which has no brand record.
 * Decorative: the brand name is always written next to it.
 */
export function TenantMark({
  name,
  imageUrl,
  fixture = false,
  compact = false,
}: {
  name: string;
  imageUrl?: string | null;
  fixture?: boolean;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "tenant-mark tenant-mark--compact" : "tenant-mark"} aria-hidden="true">
      <span className="tenant-mark__icon" data-kind={imageUrl ? "image" : fixture ? "drawn" : "initial"}>
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt="" />
        ) : fixture ? (
          <svg viewBox="0 0 64 64" role="presentation">
            <path d="M16 45V18l16 22V18l16 27" />
            <path className="tenant-mark__steam" d="M22 13c3-4 7-4 10 0 3 4 7 4 10 0" />
            <circle cx="49" cy="17" r="3" />
          </svg>
        ) : (
          <span className="tenant-mark__initial">{name.trim().charAt(0).toUpperCase()}</span>
        )}
      </span>
      <span className="tenant-mark__word">{name}</span>
    </div>
  );
}

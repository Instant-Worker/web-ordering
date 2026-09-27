/** Servana's mark (a serving cloche with a wisp of steam) and wordmark. Decorative: the link around it carries the name. */
export function ServanaLogo({ tone = "dark" }: { tone?: "dark" | "light" }) {
  return (
    <span className={`site-logo site-logo--${tone}`} aria-hidden="true">
      <svg className="site-logo__mark" viewBox="0 0 40 40" focusable="false">
        <rect width="40" height="40" rx="11" className="site-logo__tile" />
        <path d="M20 7.5c-1.6 1.4-1.6 2.9 0 4.3" className="site-logo__steam" />
        <circle cx="20" cy="15" r="1.8" className="site-logo__knob" />
        <path d="M9.5 27a10.5 10.5 0 0 1 21 0Z" className="site-logo__lid" />
        <rect x="7" y="28" width="26" height="3" rx="1.5" className="site-logo__plate" />
      </svg>
      <span className="site-logo__word">Servana</span>
    </span>
  );
}

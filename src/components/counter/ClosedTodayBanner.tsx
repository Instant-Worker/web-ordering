import { IconCalendar } from "./icons";

/**
 * Today is a closure date in Studio (#368). A closure stops guest orders only: the till keeps selling,
 * and this line tells staff why no online orders come in. Nothing to press, so it never blocks a sale.
 */
export function ClosedTodayBanner({ closedToday }: { closedToday: boolean | undefined }) {
  if (!closedToday) return null;
  return (
    <div className="c-closed-banner" role="status">
      <IconCalendar width={22} height={22} aria-hidden="true" />
      <p>
        <strong>Hari ini cabang ditandai tutup.</strong>
        <small>Tamu tidak bisa memesan online. Kasir tetap bisa menjual.</small>
      </p>
    </div>
  );
}

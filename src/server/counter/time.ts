/**
 * The business date of a moment at a store: its local date, moved back one day before the cutoff, so
 * a sale at 01:30 with a 04:00 cutoff belongs to the evening before.
 */
export function businessDateAt(at: Date, timezone: string, cutoff: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const localTime = `${parts.hour}:${parts.minute}:${parts.second}`;
  const localDate = `${parts.year}-${parts.month}-${parts.day}`;
  if (localTime >= normalizeTime(cutoff)) return localDate;
  const previous = new Date(`${localDate}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

function normalizeTime(value: string): string {
  const [h = "00", m = "00", s = "00"] = value.split(":");
  return `${h.padStart(2, "0")}:${m.padStart(2, "0")}:${s.slice(0, 2).padStart(2, "0")}`;
}

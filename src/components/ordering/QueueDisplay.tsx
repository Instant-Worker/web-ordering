"use client";

import { useEffect, useRef, useState } from "react";
import { motionDuration } from "@/lib/motion";
import { QUEUE_POLL_MS, QUEUE_STALE_MS, newlyReady, queueKey, type QueueColumn, type QueueEntry } from "@/lib/ordering/queue";

const COLUMNS: { id: QueueColumn; title: string; empty: string }[] = [
  { id: "preparing", title: "Sedang disiapkan", empty: "Belum ada pesanan." },
  { id: "ready", title: "Siap diambil", empty: "Belum ada yang siap." },
];

/**
 * The wall display (ORD2-13b, ADR-099, R-BZ-11 to R-BZ-13): two columns of big numbers, no name, no price. A number that
 * enters "Siap diambil" flashes once for the `pulse` duration (1200 ms) (a still highlight under reduced motion, see the CSS) and
 * is announced politely. The server decides what is listed; this only draws it and asks again every few seconds.
 */
export function QueueDisplay({ dataUrl, initial, initialAt, timeZone }: { dataUrl: string; initial: QueueEntry[]; initialAt: string; timeZone: string }) {
  const [entries, setEntries] = useState(initial);
  const [at, setAt] = useState(() => new Date(initialAt).getTime());
  const [now, setNow] = useState(() => new Date(initialAt).getTime());
  const [fresh, setFresh] = useState<string[]>([]);
  const [announce, setAnnounce] = useState("");
  const shown = useRef(initial);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const response = await fetch(dataUrl, { cache: "no-store" });
        if (response.ok) {
          const body = (await response.json()) as { entries: QueueEntry[]; at: string };
          if (live) {
            const added = newlyReady(shown.current, body.entries);
            shown.current = body.entries;
            setEntries(body.entries);
            setAt(new Date(body.at).getTime());
            if (added.length) {
              const keys = added.map(queueKey);
              setFresh((current) => [...current, ...keys]);
              setAnnounce(`${added.map((e) => (e.kind === "buzzer" ? `Buzzer ${e.label}` : `Kode ${e.label}`)).join(", ")} siap diambil`);
              setTimeout(() => live && setFresh((current) => current.filter((key) => !keys.includes(key))), motionDuration.pulse);
            }
          }
        }
      } catch {
        // The clock below says "Menyambung ulang" once the answer is late.
      }
      if (live) timer = setTimeout(poll, QUEUE_POLL_MS);
    }
    timer = setTimeout(poll, QUEUE_POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      live = false;
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [dataUrl]);

  const offline = now - at > QUEUE_STALE_MS;
  const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone }).format(at).replace(":", ".");

  return (
    <main className="queue-screen">
      <div className="queue-screen__columns">
        {COLUMNS.map((column) => {
          const list = entries.filter((e) => e.column === column.id);
          return (
            <section key={column.id} className="queue-col" data-column={column.id} aria-labelledby={`queue-${column.id}`}>
              <h2 id={`queue-${column.id}`}>{column.title}</h2>
              {list.length ? (
                <ul>
                  {list.map((e) => (
                    <li key={queueKey(e)} className="queue-card" data-kind={e.kind} data-new={fresh.includes(queueKey(e)) ? "" : undefined} data-taken={e.taken ? "" : undefined}>
                      {e.kind === "code" ? <small>Kode</small> : null}
                      <strong aria-label={`${e.kind === "buzzer" ? "Buzzer" : "Kode"} ${e.label}${e.taken ? ", sudah diambil" : ""}`}>{e.label}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="queue-col__empty">{column.empty}</p>
              )}
            </section>
          );
        })}
      </div>
      <footer className="queue-screen__foot" data-offline={offline ? "" : undefined}>
        <span>{offline ? "Menyambung ulang" : "Diperbarui otomatis"}</span>
        <span>Data terakhir pukul {clock}</span>
      </footer>
      <p className="queue-sr" role="status" aria-live="polite">
        {announce}
      </p>
    </main>
  );
}

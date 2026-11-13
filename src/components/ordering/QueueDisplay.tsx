"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motionDuration } from "@/lib/motion";
import { QUEUE_PAGE_MS, QUEUE_POLL_MS, QUEUE_STALE_MS, newlyReady, queuePage, queueCardKey, queueKey, type QueueColumn, type QueueEntry } from "@/lib/ordering/queue";

const COLUMNS: { id: QueueColumn; title: string; empty: string }[] = [
  { id: "preparing", title: "Sedang disiapkan", empty: "Belum ada pesanan." },
  { id: "ready", title: "Siap diambil", empty: "Belum ada yang siap." },
];

/** How many cards fit in the list: columns times rows, read from the laid-out grid. 0 when nothing is laid out yet (then all show). */
function fitCount(list: HTMLElement): number {
  const first = list.firstElementChild as HTMLElement | null;
  const style = getComputedStyle(list);
  const columns = style.gridTemplateColumns.split(" ").filter(Boolean).length;
  if (!first || !first.offsetHeight || !list.clientHeight || !columns) return 0;
  const gap = parseFloat(style.rowGap) || 0;
  return columns * Math.max(1, Math.floor((list.clientHeight + gap) / (first.offsetHeight + gap)));
}

/** Two soft notes through the audio context made on the staff's tap (browsers block sound before a tap). */
function chime(audio: AudioContext) {
  [660, 880].forEach((hz, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + i * 0.22;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.25, start + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.4);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + 0.45);
  });
}

/** What an address without a valid screen token shows (ADR-104): how to pair, and no data. */
export function QueueUnpaired() {
  return (
    <main className="queue-screen queue-screen--unpaired">
      <h1>Pasang layar ini dengan kode dari Studio</h1>
      <p>Buat layar antrean di Servana Studio, di Perangkat toko, lalu buka tautan yang ditampilkan di layar ini.</p>
    </main>
  );
}

/**
 * The wall display (ORD2-13b, ADR-099, R-BZ-11 to R-BZ-13): two columns of big numbers, no name, no price. A number that
 * enters "Siap diambil" flashes once for the `pulse` duration (1200 ms) (a still highlight under reduced motion, see the CSS) and
 * is announced politely. The server decides what is listed; this only draws it and asks again every few seconds. The screen is
 * as tall as the display and never scrolls (#919): a column with more numbers than fit turns pages by itself, with "Halaman 2 dari 4"
 * under it, so every number is shown in turn. A page turn is not motion, so reduced motion needs no other behaviour.
 */
export function QueueDisplay({ dataUrl, initial, initialAt, timeZone }: { dataUrl: string; initial: QueueEntry[]; initialAt: string; timeZone: string }) {
  const [entries, setEntries] = useState(initial);
  const [at, setAt] = useState(() => new Date(initialAt).getTime());
  const [now, setNow] = useState(() => new Date(initialAt).getTime());
  const [fresh, setFresh] = useState<string[]>([]);
  const [announce, setAnnounce] = useState("");
  const shown = useRef(initial);
  const lists = useRef<Record<string, HTMLUListElement | null>>({});
  const [capacity, setCapacity] = useState<Record<string, number>>({});
  const [turn, setTurn] = useState(0);
  const [unpaired, setUnpaired] = useState(false);
  // Off by default (R-BZ-12): staff turn the sound on with one tap, which also lets the browser play it.
  const audio = useRef<AudioContext | null>(null);
  const [sound, setSound] = useState(false);
  const soundOn = useRef(false);
  function toggleSound() {
    const next = !sound;
    if (next) {
      const Context = window.AudioContext;
      if (Context) {
        audio.current ??= new Context();
        void audio.current.resume();
        chime(audio.current);
      }
    }
    soundOn.current = next;
    setSound(next);
  }

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      try {
        const response = await fetch(dataUrl, { cache: "no-store" });
        if (response.status === 401) {
          // Revoked or rotated in Studio: stop asking and show how to pair again.
          live = false;
          setUnpaired(true);
          return;
        }
        if (response.ok) {
          const body = (await response.json()) as { entries: QueueEntry[]; at: string };
          if (live) {
            const added = newlyReady(shown.current, body.entries);
            shown.current = body.entries;
            setEntries(body.entries);
            setAt(new Date(body.at).getTime());
            if (added.length) {
              if (soundOn.current && audio.current) chime(audio.current);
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
    const pager = setInterval(() => setTurn((t) => t + 1), QUEUE_PAGE_MS);
    return () => {
      clearInterval(pager);
      live = false;
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [dataUrl]);

  useLayoutEffect(() => {
    const measure = () => {
      const next: Record<string, number> = {};
      for (const column of COLUMNS) {
        const list = lists.current[column.id];
        if (list) next[column.id] = fitCount(list);
      }
      setCapacity((current) => (COLUMNS.every((c) => (current[c.id] ?? 0) === (next[c.id] ?? 0)) ? current : { ...current, ...next }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const column of COLUMNS) if (lists.current[column.id]) observer.observe(lists.current[column.id]!);
    return () => observer.disconnect();
  }, [entries, turn]);

  if (unpaired) return <QueueUnpaired />;

  const offline = now - at > QUEUE_STALE_MS;
  const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone }).format(at).replace(":", ".");

  return (
    <main className="queue-screen">
      <div className="queue-screen__columns">
        {COLUMNS.map((column) => {
          const all = entries.filter((e) => e.column === column.id);
          // A number that just turned ready goes first, so it is on the page that shows.
          const list = column.id === "ready" ? [...all.filter((e) => fresh.includes(queueKey(e))), ...all.filter((e) => !fresh.includes(queueKey(e)))] : all;
          const view = queuePage(list.length, capacity[column.id] ?? 0, turn);
          return (
            <section key={column.id} className="queue-col" data-column={column.id} aria-labelledby={`queue-${column.id}`}>
              <h2 id={`queue-${column.id}`}>{column.title}</h2>
              {list.length ? (
                <ul ref={(node) => void (lists.current[column.id] = node)}>
                  {list.slice(view.from, view.to).map((e) => (
                    <li key={queueCardKey(e)} className="queue-card" data-kind={e.kind} data-new={fresh.includes(queueKey(e)) ? "" : undefined} data-taken={e.taken ? "" : undefined}>
                      {e.kind === "code" ? <small>Kode</small> : null}
                      <strong aria-label={`${e.kind === "buzzer" ? "Buzzer" : "Kode"} ${e.label}${e.time ? `, pukul ${e.time}` : ""}${e.taken ? ", sudah diambil" : ""}`}>{e.label}</strong>
                      {e.time ? <small>{e.time}</small> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="queue-col__empty">{column.empty}</p>
              )}
              {view.pages > 1 ? (
                <p className="queue-col__page">
                  Halaman {view.page + 1} dari {view.pages}
                </p>
              ) : null}
            </section>
          );
        })}
      </div>
      <footer className="queue-screen__foot" data-offline={offline ? "" : undefined}>
        <span>{offline ? "Menyambung ulang" : "Diperbarui otomatis"}</span>
        <button type="button" className="queue-screen__sound" aria-pressed={sound} onClick={toggleSound}>
          {sound ? "Bunyi menyala" : "Nyalakan bunyi"}
        </button>
        <span>Data terakhir pukul {clock}</span>
      </footer>
      <p className="queue-sr" role="status" aria-live="polite">
        {announce}
      </p>
    </main>
  );
}

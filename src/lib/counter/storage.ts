import { nativeBridge } from "@/lib/printing/bridge";
import { journalJob, type JournalEntry, type JournalStore } from "@/lib/printing/spooler";

/*
 * Where the Counter app keeps what must survive a restart. Inside the Android shell the device token
 * goes to encrypted storage (Android Keystore); in a plain browser, used for development and demos, it
 * falls back to localStorage.
 */

const PREFIX = "servana.counter.";

function local(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export async function readSecret(key: string): Promise<string | null> {
  const bridge = nativeBridge();
  if (bridge) return bridge.secureGet(PREFIX + key);
  return local()?.getItem(PREFIX + key) ?? null;
}

export async function writeSecret(key: string, value: string | null): Promise<void> {
  const bridge = nativeBridge();
  if (bridge) return bridge.secureSet(PREFIX + key, value);
  const storage = local();
  if (!storage) return;
  if (value === null) storage.removeItem(PREFIX + key);
  else storage.setItem(PREFIX + key, value);
}

/** An entry as it may rest in storage: without the job's document, whatever the caller handed over. */
function scrub(entry: JournalEntry): JournalEntry {
  return entry?.job && entry.job.document !== null ? { ...entry, job: journalJob(entry.job) } : entry;
}

/**
 * The print journal. localStorage writes are synchronous, so an entry is saved before the next step.
 * localStorage is not encrypted, so the journal never holds a job's document (customer names, notes):
 * the spooler leaves it out, save() drops one it is handed anyway, and load() rewrites entries an older
 * app version saved with it.
 */
export class LocalJournal implements JournalStore {
  constructor(
    private readonly key = `${PREFIX}print-journal`,
    private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = local(),
  ) {}

  private read(): Record<string, JournalEntry> {
    let entries: Record<string, JournalEntry>;
    try {
      entries = JSON.parse(this.storage?.getItem(this.key) ?? "{}") as Record<string, JournalEntry>;
    } catch {
      return {};
    }
    if (!entries || typeof entries !== "object") return {};
    let scrubbed = false;
    for (const [jobId, entry] of Object.entries(entries)) {
      const clean = scrub(entry);
      if (clean !== entry) {
        entries[jobId] = clean;
        scrubbed = true;
      }
    }
    if (scrubbed) this.write(entries);
    return entries;
  }

  private write(entries: Record<string, JournalEntry>) {
    this.storage?.setItem(this.key, JSON.stringify(entries));
  }

  async load(): Promise<JournalEntry[]> {
    return Object.values(this.read());
  }

  async save(entry: JournalEntry): Promise<void> {
    const entries = this.read();
    entries[entry.jobId] = scrub(entry);
    this.write(entries);
  }

  async remove(jobId: string): Promise<void> {
    const entries = this.read();
    delete entries[jobId];
    this.write(entries);
  }
}

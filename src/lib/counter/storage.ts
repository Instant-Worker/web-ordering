import { nativeBridge } from "@/lib/printing/bridge";
import type { JournalEntry, JournalStore } from "@/lib/printing/spooler";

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

/** The print journal. localStorage writes are synchronous, so an entry is saved before the next step. */
export class LocalJournal implements JournalStore {
  constructor(
    private readonly key = `${PREFIX}print-journal`,
    private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = local(),
  ) {}

  private read(): Record<string, JournalEntry> {
    try {
      return JSON.parse(this.storage?.getItem(this.key) ?? "{}") as Record<string, JournalEntry>;
    } catch {
      return {};
    }
  }

  private write(entries: Record<string, JournalEntry>) {
    this.storage?.setItem(this.key, JSON.stringify(entries));
  }

  async load(): Promise<JournalEntry[]> {
    return Object.values(this.read());
  }

  async save(entry: JournalEntry): Promise<void> {
    const entries = this.read();
    entries[entry.jobId] = entry;
    this.write(entries);
  }

  async remove(jobId: string): Promise<void> {
    const entries = this.read();
    delete entries[jobId];
    this.write(entries);
  }
}

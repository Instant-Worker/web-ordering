"use client";

import { useBringIntoView } from "./ResultMessage";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { STYLE_TEXT_MAX, STYLE_VARIABLES, outgoingPromoSubject, quotedWords, receiptTextError, wordNoun, styleTextError, styleVariableSet, type StyleTextChannel } from "@/lib/crm/style-text";
import type { ReceiptDetail } from "@/lib/crm/receipt-detail";
import { renderEmailHtml, type EmailBrand, type EmailFooterParts } from "@/lib/crm/email-html";
import { whatsAppRuns } from "@/lib/crm/whatsapp-text";
import { draftReplay } from "@/lib/crm/style-draft";

/** One style's text on one channel, as the server sends it (`StyleText` in src/server/crm/styles.ts). */
export interface EditorText {
  key: string;
  channel: StyleTextChannel;
  subject: string | null;
  body: string;
  defaultSubject: string | null;
  defaultBody: string;
  edited: boolean;
  /** When the server last saved this text (ISO), or null; a stored draft names the version it was typed on (#599). */
  updatedAt?: string | null;
}

export interface EditorResult {
  error?: string;
  text?: EditorText;
  previous?: { subject: string | null; body: string };
}

export interface SystemText {
  id: string;
  label: string;
  body: string;
  /** Why it cannot be changed, in one or two sentences. */
  note: string;
}

export interface StyleTestResult {
  error?: string;
  /** Where the test went, in a sentence. */
  sent?: string;
}

export interface EditorSample {
  /** Values for the preview, by variable key ({{nama}} → "Rani"). */
  values: Record<string, string>;
  /** {{hadiah}} as WhatsApp shows it (code in *bold*) and as email shows it. */
  rewardWhatsApp: string;
  rewardEmail: string;
  /** The example struk the email preview draws under a struk text. */
  receipt: ReceiptDetail;
  code: string;
  summary: string;
  orderUrl: string | null;
  place: string | null;
  /** The footer of a promo, with its reason and unsubscribe link. */
  footer: EmailFooterParts;
  /** The footer of an automatic message: why a customer gets it, no unsubscribe link. */
  accountFooter: EmailFooterParts;
}

const PROMO_ITEMS: Record<string, string> = {
  lapsed: "Lama tidak datang",
  loyal: "Pelanggan setia",
  birthday: "Ulang tahun",
  everyone: "Semua pelanggan",
};
const AUTO_ITEMS: Record<string, string> = {
  first_order: "Setelah pesanan pertama",
  points_expiring: "Poin mau hangus",
  tier_upgraded: "Naik level",
};
// The digital receipt (#402): sent after a paid order, so it sits with the automatic messages.
const RECEIPT_ITEMS: Record<string, string> = { order: "Struk digital" };
const STYLE_NAMES: Record<string, string> = { santai: "Santai", singkat: "Singkat", formal: "Formal" };
const STYLE_ORDER = ["santai", "singkat", "formal"];

interface Item {
  id: string;
  group: "Promo" | "Pesan otomatis";
  label: string;
  title: string;
  styles: string[];
  keyOf: (style: string) => string;
}

function itemsOf(texts: readonly EditorText[]): Item[] {
  const keys = [...new Set(texts.map((t) => t.key))];
  const items: Item[] = [];
  for (const [group, prefix, labels] of [
    ["Promo", "promo", PROMO_ITEMS],
    ["Pesan otomatis", "auto", AUTO_ITEMS],
    ["Pesan otomatis", "receipt", RECEIPT_ITEMS],
  ] as const) {
    for (const [kind, label] of Object.entries(labels)) {
      const styles = STYLE_ORDER.filter((s) => keys.includes(`${prefix}.${kind}.${s}`));
      if (!styles.length) continue;
      items.push({
        id: `${prefix}.${kind}`,
        group,
        label,
        title: group === "Promo" ? `Promo ${label.toLowerCase()}` : label,
        styles,
        keyOf: (style) => `${prefix}.${kind}.${style}`,
      });
    }
  }
  return items;
}

const slot = (channel: StyleTextChannel, key: string) => `${channel}:${key}`;

/** {{key}} filled with the sample; anything unknown stays as written, so the owner sees it. */
function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key: string) => values[key] ?? match);
}

/** *x* shown bold, as WhatsApp does. */
function whatsAppText(text: string): ReactNode[] {
  return whatsAppRuns(text).map((run, i) => (run.bold ? <strong key={i}>{run.text}</strong> : run.text));
}

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "invalid"; message: string } | { kind: "failed"; message: string };

/**
 * Studio › Kirim pesan › Isi pesan (#539, canvas pm-4 and pm-5): each promo and automatic message,
 * per channel and style, with its preview. Saves itself after a pause; a text with an unknown
 * variable is not saved and the message keeps the last valid text. "Kembalikan ke teks awal" can be
 * undone. System texts are read-only.
 */
export function StyleTextEditor({
  texts,
  systemTexts,
  canEdit,
  brand,
  sample,
  save,
  reset,
  delay = 700,
  draftKey,
  offChannels = [],
  sendTest,
  testTargets = { email: null, whatsapp: null },
}: {
  texts: readonly EditorText[];
  systemTexts: readonly SystemText[];
  canEdit: boolean;
  brand: EmailBrand;
  sample: EditorSample;
  save: (input: { key: string; channel: StyleTextChannel; subject: string | null; body: string }) => Promise<EditorResult>;
  reset: (input: { key: string; channel: StyleTextChannel }) => Promise<EditorResult>;
  delay?: number;
  /**
   * Where this browser keeps typed words until the server has them (#583): a save sent on the way out
   * of a reload can be cut off, so the next visit sends it again. One key per merchant.
   */
  draftKey?: string;
  /** Channels with no sender on this server: the text stays editable, Kirim tes waits (teks-pesan, OpenWA saja). */
  offChannels?: readonly StyleTextChannel[];
  /** "Kirim tes": the saved text with sample data to the person's own address (#539). */
  sendTest?: (input: { key: string; channel: StyleTextChannel; nonce: string }) => Promise<StyleTestResult>;
  /** Where a test goes: the account's email, and the person's own WhatsApp number that agreed to the daily summary. */
  testTargets?: { email: string | null; whatsapp: string | null };
}) {
  const items = useMemo(() => itemsOf(texts), [texts]);
  const [store, setStore] = useState(() => new Map(texts.map((t) => [slot(t.channel, t.key), t])));
  const [itemId, setItemId] = useState(items[0]?.id ?? "");
  const [systemId, setSystemId] = useState<string | null>(null);
  const [channel, setChannel] = useState<StyleTextChannel>("whatsapp");
  const [style, setStyle] = useState(items[0]?.styles[0] ?? "santai");
  const [draft, setDraft] = useState<{ subject: string; body: string } | null>(null);
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  // Words whose save on the way out failed, per slot: shown again with the reason instead of lost.
  const [unsaved, setUnsaved] = useState(() => new Map<string, { subject: string; body: string; message: string }>());
  // Drafts from this browser that met a newer save: shown with a choice instead of sent (#599 S3).
  const [conflicts, setConflicts] = useState(() => new Map<string, { key: string; channel: StyleTextChannel; subject: string | null; body: string }>());
  const [undo, setUndo] = useState<{ key: string; channel: StyleTextChannel; subject: string | null; body: string } | null>(null);
  const [pane, setPane] = useState<"edit" | "preview">("edit");
  const area = useRef<HTMLTextAreaElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ids = { body: useId(), subject: useId(), count: useId(), status: useId(), pick: useId(), test: useId(), testResult: useId() };
  const [testing, setTesting] = useState<{ kind: "idle" } | { kind: "sending" } | ({ kind: "done" } & StyleTestResult)>({ kind: "idle" });
  // One nonce per open text, kept until the server answers: a double click or a retry after a lost
  // answer is the same test at the provider (Hermes on #594). The ref also stops a second click in the
  // same tick, before the button re-renders as disabled.
  const testNonce = useRef<string | null>(null);
  const testSending = useRef(false);

  const item = items.find((i) => i.id === itemId) ?? items[0];
  const activeStyle = item && item.styles.includes(style) ? style : (item?.styles[0] ?? "santai");
  const key = item ? item.keyOf(activeStyle) : "";
  const current = store.get(slot(channel, key));
  const kept = draft ? undefined : unsaved.get(slot(channel, key));
  const subject = draft?.subject ?? kept?.subject ?? current?.subject ?? "";
  const body = draft?.body ?? kept?.body ?? current?.body ?? "";
  const shownState: SaveState = kept ? { kind: "failed", message: kept.message } : state;
  const kind = styleVariableSet(key);
  const variables = STYLE_VARIABLES[kind];
  const isReceipt = kind === "receipt";
  // A struk text saved before the rule that breaks it: the server sends the default instead (Q-2).
  const savedRefused = isReceipt && current !== undefined && receiptTextError(channel === "email" ? current.subject : null, current.body) !== null;
  // Which field a refusal is about, so only that one is marked (Q-3): each is checked with the other
  // field at its default.
  const refused = state.kind === "invalid";
  const subjectInvalid =
    refused && channel === "email" && styleTextError({ channel, subject, body: current?.defaultBody ?? body }, variables, kind) !== null;
  const bodyInvalid = refused && (channel !== "email" || styleTextError({ channel, subject: current?.defaultSubject ?? subject, body }, variables, kind) !== null || !subjectInvalid);
  const editable = canEdit && current !== undefined;
  const system = systemTexts.find((s) => s.id === systemId) ?? null;

  const forget = (at: string) =>
    setUnsaved((map) => {
      if (!map.has(at)) return map;
      const next = new Map(map);
      next.delete(at);
      return next;
    });
  const keep = (text: EditorText) => {
    setStore((map) => new Map(map).set(slot(text.channel, text.key), text));
    forget(slot(text.channel, text.key));
  };
  type SaveInput = { key: string; channel: StyleTextChannel; subject: string | null; body: string };
  /** A draft kept in the browser, with the saved version it was typed on (`updatedAt`, #599). */
  type StoredDraft = SaveInput & { base?: string | null };
  // Browser storage can be missing or refuse (private window, blocked site data): then this is a no-op.
  const readDrafts = (): Record<string, StoredDraft> => {
    if (!draftKey) return {};
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(draftKey) ?? "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, StoredDraft>) : {};
    } catch {
      return {};
    }
  };
  const writeDrafts = (drafts: Record<string, StoredDraft>) => {
    if (!draftKey) return;
    try {
      if (Object.keys(drafts).length) localStorage.setItem(draftKey, JSON.stringify(drafts));
      else localStorage.removeItem(draftKey);
    } catch {
      // Not kept in this browser; the save itself still goes out.
    }
  };
  const holdDraft = (input: SaveInput, base: string | null) => writeDrafts({ ...readDrafts(), [slot(input.channel, input.key)]: { ...input, base } });
  /** Drops the browser's copy once the server has these words, but not newer words typed meanwhile. */
  const releaseDraft = (input: SaveInput, updatedAt?: string | null) => {
    const drafts = readDrafts();
    const at = slot(input.channel, input.key);
    if (drafts[at]?.body !== input.body || (drafts[at]?.subject ?? null) !== input.subject) {
      // Newer words wait in the browser: they now stand on the version just saved, not a stranger's.
      if (drafts[at] && updatedAt !== undefined) writeDrafts({ ...drafts, [at]: { ...drafts[at]!, base: updatedAt } });
      return;
    }
    delete drafts[at];
    writeDrafts(drafts);
  };
  const dropDraft = (at: string) => {
    const drafts = readDrafts();
    delete drafts[at];
    writeDrafts(drafts);
  };
  /**
   * Saves one text. A refusal or a lost connection keeps the words for their slot with the reason,
   * so leaving the text before the answer comes never drops it (#555 review); a saved text clears it.
   */
  const persist = async (input: SaveInput): Promise<string | null> => {
    let result: EditorResult;
    try {
      result = await save(input);
    } catch {
      result = { error: "Belum tersimpan. Periksa koneksi, lalu coba lagi." };
    }
    if (result.error || !result.text) {
      const message = `${result.error ?? "Belum tersimpan. Coba lagi."} Teks Anda masih di sini.`;
      setUnsaved((map) => new Map(map).set(slot(input.channel, input.key), { subject: input.subject ?? "", body: input.body, message }));
      return message;
    }
    keep(result.text);
    releaseDraft(input, result.text.updatedAt ?? null);
    return null;
  };

  // The text waiting for its pause before it saves. Leaving it (another style, channel or message, a
  // route change, a reload or a hidden tab) saves it at once instead of dropping it (QA smoke of #555).
  const pending = useRef<{ key: string; channel: StyleTextChannel; subject: string | null; body: string } | null>(null);
  const flushRef = useRef<() => void>(() => {});
  // Kept current after each render, so the listeners below always save with the latest `save`.
  useEffect(() => {
    flushRef.current = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      const input = pending.current;
      pending.current = null;
      if (!input) return;
      void persist(input);
    };
  });

  useEffect(() => {
    const flush = () => flushRef.current();
    const hidden = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
      // Unmounting is a route change inside Studio: the waiting text still saves.
      flush();
    };
  }, []);

  // Words a reload cut off on their way to the server are sent again (#583), but only onto the version
  // they were typed on. When the text was saved since, from another device or tab, nothing is sent:
  // the owner picks which words stay (#599 S3).
  useEffect(() => {
    if (!canEdit) return;
    for (const input of Object.values(readDrafts())) {
      if (input && typeof input.key === "string" && typeof input.body === "string" && (input.channel === "whatsapp" || input.channel === "email")) {
        const again = { key: input.key, channel: input.channel, subject: typeof input.subject === "string" ? input.subject : null, body: input.body };
        const at = slot(again.channel, again.key);
        const replay = draftReplay({ ...again, base: input.base }, store.get(at));
        // After this render: the save answers asynchronously and only then updates the editor.
        if (replay === "drop") dropDraft(at);
        else if (replay === "send") void Promise.resolve().then(() => persist(again));
        else void Promise.resolve().then(() => setConflicts((map) => new Map(map).set(at, again)));
      }
    }
    // Once, when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (next: () => void) => {
    flushRef.current();
    setDraft(null);
    setState({ kind: "idle" });
    setUndo(null);
    setTesting({ kind: "idle" });
    testNonce.current = null;
    next();
  };

  const send = async (input: { key: string; channel: StyleTextChannel; subject: string | null; body: string }) => {
    pending.current = null;
    setState({ kind: "saving" });
    const failed = await persist(input);
    setState(failed ? { kind: "failed", message: failed } : { kind: "saved" });
  };

  const settle = (at: string) =>
    setConflicts((map) => {
      if (!map.has(at)) return map;
      const next = new Map(map);
      next.delete(at);
      return next;
    });
  const conflict = conflicts.get(slot(channel, key));
  /** The owner's answer to a draft that met a newer save: send the browser's words, or drop them. */
  const resolveConflict = (useDraft: boolean) => {
    if (!conflict) return;
    const at = slot(conflict.channel, conflict.key);
    settle(at);
    if (useDraft) {
      setDraft({ subject: conflict.subject ?? "", body: conflict.body });
      void send(conflict);
    } else {
      dropDraft(at);
    }
  };

  const change = (next: { subject: string; body: string }) => {
    // Typing answers the question too: the new words stand on the saved text the owner sees.
    settle(slot(channel, key));
    setDraft(next);
    forget(slot(channel, key));
    setUndo(null);
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    const message = styleTextError({ channel, subject: next.subject, body: next.body }, variables, styleVariableSet(key));
    if (message) return setState({ kind: "invalid", message });
    setState({ kind: "idle" });
    const target = { key, channel, subject: channel === "email" ? next.subject : null, body: next.body };
    pending.current = target;
    holdDraft(target, current?.updatedAt ?? null);
    timer.current = setTimeout(() => void send(target), delay);
  };

  const insert = (variable: string) => {
    const el = area.current;
    const token = `{{${variable}}}`;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    change({ subject, body: body.slice(0, start) + token + body.slice(end) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const restore = async () => {
    if (timer.current) clearTimeout(timer.current);
    forget(slot(channel, key));
    pending.current = null;
    setState({ kind: "saving" });
    const result = await reset({ key, channel });
    if (result.error || !result.text) return setState({ kind: "failed", message: result.error ?? "Belum tersimpan. Coba lagi." });
    keep(result.text);
    setDraft(null);
    setState({ kind: "idle" });
    if (result.previous) setUndo({ key, channel, ...result.previous });
    // The button stays, so keyboard focus moves to the text it just changed.
    requestAnimationFrame(() => area.current?.focus());
  };

  const undoReset = async () => {
    if (!undo) return;
    const input = undo;
    setUndo(null);
    await send(input);
    // "Urungkan" disappears with the toast; focus goes back to the text instead of the page.
    requestAnimationFrame(() => area.current?.focus());
  };

  const editedItem = (it: Item) => it.styles.some((s) => (["whatsapp", "email"] as const).some((c) => store.get(slot(c, it.keyOf(s)))?.edited));
  /**
   * Where a draft from this browser waits for the owner's choice (QA on #600): the list, the picker,
   * the channel and the style say so, since the question only shows on the text it belongs to.
   */
  const waitsIn = (channels: readonly StyleTextChannel[], keys: readonly string[]) => canEdit && channels.some((c) => keys.some((k) => conflicts.has(slot(c, k))));
  const waitingItem = (it: Item) => waitsIn(["whatsapp", "email"], it.styles.map(it.keyOf));

  const values = { ...sample.values, hadiah: channel === "whatsapp" ? sample.rewardWhatsApp : sample.rewardEmail };
  const filledBody = fill(body, values);
  // A promo subject saved before the rule of 20 Oct is replaced when it is sent: said on opening, not only on typing (#676).
  const savedOut =
    kind === "promo" && channel === "email" && !draft && !kept && current ? outgoingPromoSubject(fill(current.subject ?? "", values), sample.values.cabang) : null;
  const purpose = key.startsWith("promo.") ? "marketing" : "transactional";
  const emailHtml =
    channel === "email" && !system
      ? renderEmailHtml({
          brand,
          place: sample.place,
          subject: fill(subject, values) || " ",
          body: filledBody,
          receipt: key.startsWith("receipt.order.") ? sample.receipt : null,
          reward: body.includes("{{hadiah}}") ? { sentence: sample.rewardEmail, code: sample.code, summary: sample.summary } : null,
          button: purpose === "marketing" && sample.orderUrl ? { label: "Pesan sekarang", url: sample.orderUrl } : null,
          footer: purpose === "marketing" ? sample.footer : sample.accountFooter,
          inert: true,
          purpose,
        })
      : "";

  const channelName = channel === "whatsapp" ? "WhatsApp" : "Email";
  const offline = offChannels.includes(channel);
  const target = testTargets[channel];
  // The test sends what is saved, so words still on their way wait for the save first.
  const waitingForSave = shownState.kind === "invalid" || shownState.kind === "failed" || state.kind === "saving" || (draft !== null && state.kind !== "saved");
  const testHeld = offline
    ? `Kirim tes menunggu sampai ${channelName} tersambung.`
    : !target
      ? channel === "whatsapp"
        ? "Tambahkan nomor WhatsApp Anda di Ringkasan harian dan setujui dulu, lalu tes dikirim ke sana."
        : "Akun Anda belum punya alamat email."
      : waitingForSave
        ? "Tunggu sampai teks tersimpan."
        : null;
  const testNote = testHeld ?? `Teks tersimpan dikirim ke ${channel === "whatsapp" ? `WhatsApp ${target}` : target} dengan contoh data.`;
  const runTest = async () => {
    if (!sendTest || testHeld || testSending.current) return;
    testSending.current = true;
    setTesting({ kind: "sending" });
    const nonce = (testNonce.current ??= crypto.randomUUID().replace(/-/g, ""));
    let result: StyleTestResult;
    try {
      result = await sendTest({ key, channel, nonce });
      // Answered: the next click is a new test.
      testNonce.current = null;
    } catch {
      result = { error: "Tes belum terkirim. Periksa koneksi, lalu coba lagi." };
    } finally {
      testSending.current = false;
    }
    setTesting({ kind: "done", ...result });
  };

  const status =
    shownState.kind === "invalid"
      ? `${shownState.message} Teks belum disimpan; pesan tetap memakai versi terakhir yang benar.`
      : shownState.kind === "failed"
        ? shownState.message
        : shownState.kind === "saving"
          ? "Menyimpan…"
          : shownState.kind === "saved"
            ? "Tersimpan otomatis"
            : "";
  // A rejected text or a failed save is brought into view; "Tersimpan otomatis" while typing is not.
  const statusView = useBringIntoView<HTMLParagraphElement>(shownState.kind === "invalid" || shownState.kind === "failed" ? status : "");
  const testView = useBringIntoView<HTMLParagraphElement>(testing.kind === "done" ? (testing.error ?? testing.sent) : "");

  const nav = (
    <nav className="crm-texts-nav" aria-label="Daftar pesan">
      {(["Promo", "Pesan otomatis"] as const).map((group) => (
        <div key={group} className="crm-texts-group">
          <p className="crm-texts-heading">{group}</p>
          {items
            .filter((it) => it.group === group)
            .map((it) => (
              <button
                key={it.id}
                type="button"
                className="crm-texts-item"
                aria-current={!system && it.id === item?.id ? "true" : undefined}
                onClick={() => pick(() => (setItemId(it.id), setSystemId(null)))}
              >
                <span>{it.label}</span>
                {/* A space before each mark, so a screen reader says "Ulang tahun diubah", not one word (Hermes on #609). */}
                {editedItem(it) && <> <span className="crm-texts-badge">diubah</span></>}
                {waitingItem(it) && <> <span className="crm-texts-badge">draf menunggu</span></>}
              </button>
            ))}
        </div>
      ))}
      {systemTexts.length > 0 && (
        <div className="crm-texts-group">
          <p className="crm-texts-heading">Teks sistem</p>
          {systemTexts.map((s) => (
            <button key={s.id} type="button" className="crm-texts-item" aria-current={system?.id === s.id ? "true" : undefined} onClick={() => pick(() => setSystemId(s.id))}>
              <span>{s.label}</span>
            </button>
          ))}
        </div>
      )}
    </nav>
  );

  const picker = (
    <label className="crm-texts-pick" htmlFor={ids.pick}>
      <span>Pesan</span>
      <select
        id={ids.pick}
        value={system ? `system:${system.id}` : (item?.id ?? "")}
        onChange={(e) => {
          const value = e.target.value;
          pick(() => (value.startsWith("system:") ? setSystemId(value.slice(7)) : (setItemId(value), setSystemId(null))));
        }}
      >
        {(["Promo", "Pesan otomatis"] as const).map((group) => (
          <optgroup key={group} label={group}>
            {items
              .filter((it) => it.group === group)
              .map((it) => (
                <option key={it.id} value={it.id}>
                  {it.label}
                  {editedItem(it) ? " (diubah)" : ""}
                  {waitingItem(it) ? " (draf menunggu)" : ""}
                </option>
              ))}
          </optgroup>
        ))}
        {systemTexts.length > 0 && (
          <optgroup label="Teks sistem">
            {systemTexts.map((s) => (
              <option key={s.id} value={`system:${s.id}`}>
                {s.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );

  if (!item) return null;

  return (
    <div className="crm-texts" data-pane={pane}>
      {nav}
      <div className="crm-texts-main">
        {picker}
        {system ? (
          <div className="crm-texts-edit" data-system="">
            <h3 className="crm-texts-title">{system.label}</h3>
            <div className="crm-texts-lock">
              <strong>Teks sistem, tidak bisa diubah.</strong>
              <span>{system.note}</span>
            </div>
            <p className="crm-texts-readonly">{whatsAppText(system.body)}</p>
          </div>
        ) : (
          <>
            <div className="crm-texts-edit">
              <h3 className="crm-texts-title">{item.title}</h3>
              {isReceipt && <p className="admin-muted">Struk hanya untuk info pesanan, jangan isi promo.</p>}
              <div className="crm-texts-row">
                <div className="crm-seg" role="group" aria-label="Saluran">
                  {(["whatsapp", "email"] as const).map((c) => (
                    <button key={c} type="button" aria-pressed={channel === c} onClick={() => pick(() => setChannel(c))}>
                      {c === "whatsapp" ? "WhatsApp" : "Email"}
                      {waitsIn([c], item.styles.map(item.keyOf)) && <> <span className="crm-texts-badge">draf</span></>}
                    </button>
                  ))}
                </div>
                <div className="crm-texts-styles" role="group" aria-label="Gaya">
                  {item.styles.map((s) => (
                    <button key={s} type="button" className="crm-texts-chip" aria-pressed={activeStyle === s} onClick={() => pick(() => setStyle(s))}>
                      {STYLE_NAMES[s]}
                      {waitsIn([channel], [item.keyOf(s)]) && <> <span className="crm-texts-badge">draf</span></>}
                    </button>
                  ))}
                </div>
              </div>

              {!canEdit && <p className="admin-muted">Akun Anda hanya bisa melihat isi pesan.</p>}

              {savedRefused && (
                <div className="crm-texts-lock" role="note">
                  <strong>Teks ini tidak dikirim karena berisi promo atau link.</strong>{" "}
                  <span>Struk memakai teks awal sampai teks ini diperbaiki.</span>
                </div>
              )}

              {savedOut?.word != null && (
                <div className="crm-texts-lock" role="note">
                  <strong>Subjek ini diganti saat dikirim karena {savedOut.bySender ? "nama pengirim " : ""}menyebut {quotedWords(savedOut.words)}.</strong>{" "}
                  <span>Email promo keluar dengan subjek seperti &apos;{savedOut.subject}&apos; (nama cabang mengikuti cabang terakhir pelanggan) sampai {wordNoun(savedOut.words)} itu diganti.</span>
                </div>
              )}

              {conflict && canEdit && (
                <div className="crm-texts-lock crm-texts-conflict" role="note">
                  <strong>Teks ini diubah di perangkat lain setelah Anda mengetik di browser ini.</strong>{" "}
                  <span>Yang tampil di bawah adalah teks tersimpan. Teks dari browser ini belum dikirim:</span>
                  {/* An email draft is its subject too: both are what "Pakai teks dari browser ini" saves (QA on #600). */}
                  {conflict.channel === "email" && (
                    <p className="crm-texts-readonly">
                      <strong>Subjek:</strong> {conflict.subject ?? ""}
                    </p>
                  )}
                  <p className="crm-texts-readonly">{whatsAppText(conflict.body)}</p>
                  <div className="crm-texts-actions">
                    <button type="button" className="admin-button" onClick={() => resolveConflict(true)}>
                      Pakai teks dari browser ini
                    </button>
                    <button type="button" className="admin-button admin-button-quiet" onClick={() => resolveConflict(false)}>
                      Pakai teks tersimpan
                    </button>
                  </div>
                </div>
              )}

              {offline && (
                <div className="crm-texts-lock" role="note">
                  <strong>{channelName} belum tersambung.</strong>{" "}
                  <span>Teks tetap bisa diubah dan disimpan. Kirim tes bisa dipakai setelah tersambung.</span>
                </div>
              )}

              {editable ? (
                <>
                  {channel === "email" && (
                    <div className="crm-texts-field">
                      <label htmlFor={ids.subject}>Subjek</label>
                      <input
                        id={ids.subject}
                        value={subject}
                        maxLength={150}
                        aria-invalid={subjectInvalid || undefined}
                        aria-describedby={ids.status}
                        onChange={(e) => change({ subject: e.target.value, body })}
                      />
                    </div>
                  )}
                  <div className="crm-texts-field">
                    <div className="crm-texts-label">
                      <label htmlFor={ids.body}>Isi pesan</label>
                      <span id={ids.count} className="admin-muted">
                        {body.length.toLocaleString("id-ID")} / {STYLE_TEXT_MAX.toLocaleString("id-ID")} huruf
                      </span>
                    </div>
                    <textarea
                      ref={area}
                      id={ids.body}
                      rows={6}
                      value={body}
                      aria-invalid={bodyInvalid || undefined}
                      aria-describedby={`${ids.count} ${ids.status}`}
                      onChange={(e) => change({ subject, body: e.target.value })}
                    />
                  </div>
                  <div className="crm-texts-insert">
                    <span className="admin-muted">Sisipkan:</span>
                    <ul className="crm-vars">
                      {variables.map((v) => (
                        <li key={v.key}>
                          <button type="button" onClick={() => insert(v.key)} aria-label={`Sisipkan ${v.label}`}>
                            + {v.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p ref={statusView} id={ids.status} role="status" aria-live="polite" className={shownState.kind === "invalid" || shownState.kind === "failed" ? "admin-error" : "admin-muted"}>
                    {status}
                  </p>
                  <div className="crm-texts-actions">
                    <button
                      type="button"
                      className="admin-button admin-button-quiet"
                      disabled={!current || (current.body === current.defaultBody && (channel !== "email" || current.subject === current.defaultSubject) && !draft)}
                      onClick={() => void restore()}
                    >
                      Kembalikan ke teks awal
                    </button>
                    {sendTest && (
                      <button
                        type="button"
                        className="admin-button admin-button-quiet"
                        disabled={testHeld !== null || testing.kind === "sending"}
                        aria-describedby={`${ids.test} ${ids.testResult}`}
                        onClick={() => void runTest()}
                      >
                        {testing.kind === "sending" ? "Mengirim tes…" : "Kirim tes"}
                      </button>
                    )}
                  </div>
                  {sendTest && (
                    <div className="crm-texts-test">
                      <p id={ids.test} className="admin-muted">
                        {testNote}
                      </p>
                      <p ref={testView} id={ids.testResult} role="status" aria-live="polite" className={testing.kind === "done" && testing.error ? "admin-error" : "admin-muted"}>
                        {testing.kind === "done" ? (testing.error ?? testing.sent) : ""}
                      </p>
                    </div>
                  )}
                  {undo && undo.key === key && undo.channel === channel && (
                    <div className="crm-texts-toast" role="status">
                      <span>Teks awal dipakai lagi.</span>
                      <button type="button" onClick={() => void undoReset()}>
                        Urungkan
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {channel === "email" && <p className="crm-texts-readonly">{subject}</p>}
                  <p className="crm-texts-readonly">{whatsAppText(body)}</p>
                </>
              )}
            </div>

            <div className="crm-texts-toggle crm-seg" role="group" aria-label="Tampilan">
              <button type="button" aria-pressed={pane === "edit"} onClick={() => setPane("edit")}>
                Edit
              </button>
              <button type="button" aria-pressed={pane === "preview"} onClick={() => setPane("preview")}>
                Pratinjau
              </button>
            </div>

            <div className="crm-texts-preview">
              <p className="crm-texts-heading">
                {channel === "whatsapp" ? `Pratinjau untuk ${sample.values.nama ?? "tamu"} (contoh data)` : "Pratinjau email (contoh data)"}
              </p>
              {channel === "whatsapp" ? (
                <div className="crm-template-preview" data-channel="whatsapp">
                  <small>{brand.name}</small>
                  {whatsAppText(filledBody)}
                </div>
              ) : (
                <iframe className="crm-texts-email" title="Pratinjau email" sandbox="" srcDoc={emailHtml} />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

"use client";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, Search, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { changeLines, chunks, copiesToTarget, doneStatus } from "@/lib/stores/store-copy";
import type { TargetPreview, TargetResult } from "@/server/stores/duplicate";
import type { ActionState } from "./action-state";

export interface PushGroupOption {
  id: string;
  label: string;
  help: string;
  /** Why this staff member cannot copy it, or null when they can. */
  blocked: string | null;
}

interface PushInput {
  sourceStoreId: string;
  targetStoreIds: string[];
  groups: string[];
  keepTargetPrices: boolean;
}

interface StoreCopyPushProps {
  source: { id: string; name: string };
  sources: { id: string; name: string }[];
  targets: { id: string; name: string; code: string }[];
  groups: PushGroupOption[];
  neverCopied: string;
  menuShared: string;
  /** Targets one call takes; more are sent in runs, with progress. */
  perCall: number;
  /** The page URL without the source id; picking another source reloads the page for it. */
  sourceHrefBase: string;
  doneHref: string;
  previewAction: (input: PushInput) => Promise<{ error?: string; previews?: TargetPreview[] }>;
  copyAction: (input: PushInput & { batchId: string; fingerprints: Record<string, string> }) => Promise<{ error?: string; results?: TargetResult[] }>;
  undoAction: (state: ActionState, formData: FormData) => Promise<ActionState>;
}

type Step = "choose" | "check" | "done";

/** Short store name: the merchant prefix every branch shares adds nothing to a list of branches. */
function shortName(name: string, all: readonly { name: string }[]): string {
  const first = all[0]?.name.split(" ") ?? [];
  let shared = 0;
  while (shared < first.length - 1 && all.every((s) => s.name.split(" ")[shared] === first[shared] && s.name.split(" ").length > shared + 1)) shared++;
  return all.length > 1 && shared ? name.split(" ").slice(shared).join(" ") : name;
}

/**
 * "Salin ke cabang lain" (ADR-059, cl-1..cl-3): one source, many targets. Choose, then read only what
 * changes per store, then copy; each store can be put back from history while nobody changed it since.
 */
export function StoreCopyPush(props: StoreCopyPushProps) {
  const { source, sources, targets, groups, neverCopied, menuShared, perCall } = props;
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [step, setStep] = useState<Step>("choose");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [chosen, setChosen] = useState<Set<string>>(new Set(groups.filter((g) => !g.blocked).map((g) => g.id)));
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [previews, setPreviews] = useState<TargetPreview[]>([]);
  const [results, setResults] = useState<TargetResult[]>([]);
  // Per store: the undo's answer, and whether it worked (a refusal stays visible as a failure).
  const [undone, setUndone] = useState<Record<string, { ok: boolean; text: string }>>({});
  // One id per push, so a retry or a second click finds the copies already made (idempotent on the server).
  const [batchId, setBatchId] = useState("");

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const nameOf = useMemo(() => new Map(targets.map((t) => [t.id, shortName(t.name, [source, ...targets])])), [targets, source]);
  const visible = query.trim() ? targets.filter((t) => `${t.name} ${t.code}`.toLowerCase().includes(query.trim().toLowerCase())) : targets;
  const request = (ids: string[]): PushInput => ({ sourceStoreId: source.id, targetStoreIds: ids, groups: [...chosen], keepTargetPrices: keep });

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  const check = async () => {
    setError("");
    const ids = targets.filter((t) => picked.has(t.id)).map((t) => t.id);
    const runs = chunks(ids, perCall);
    const all: TargetPreview[] = [];
    try {
      for (const [index, run] of runs.entries()) {
        setBusy(runs.length > 1 ? `Memeriksa ${Math.min((index + 1) * perCall, ids.length)} dari ${ids.length} cabang` : "Memeriksa");
        const answer = await props.previewAction(request(run));
        if (answer.error) return setError(answer.error);
        all.push(...(answer.previews ?? []));
      }
    } finally {
      setBusy(null);
    }
    setPreviews(all);
    setBatchId(crypto.randomUUID());
    setStep("check");
  };

  // A store gets the copy when a chosen group changes there and no group has a problem: the server
  // refuses the whole store over one problem, so the button never counts it (review of #214).
  const copyable = previews.filter((p) => p.preview && copiesToTarget(p.preview.groups));
  // The rest are named apart, so the check step says in one place which stores get the copy (review of #214).
  // Split by why (review 5566208928 of #350): refused over a problem, or simply nothing differs.
  const skipped = previews.filter((p) => !copyable.includes(p));
  const refused = skipped.filter((p) => !p.preview || p.preview.groups.some((g) => g.problem));
  const unchanged = skipped.filter((p) => !refused.includes(p));
  // The id stands in for a name it cannot find, so the count and the names always match.
  const names = (list: TargetPreview[]) => list.map((p) => nameOf.get(p.targetStoreId) ?? p.targetStoreId).join(", ");
  // Tax, charges, payment methods and prices reach the next orders at once: said before the copy.
  const moneyTargets = copyable.filter((p) => p.preview!.groups.some((g) => g.changed && g.money)).map((p) => nameOf.get(p.targetStoreId) ?? "");

  const copy = async () => {
    setError("");
    const runs = chunks(copyable, perCall);
    const all: TargetResult[] = [];
    try {
      for (const [index, run] of runs.entries()) {
        setBusy(runs.length > 1 ? `Menyalin ${Math.min((index + 1) * perCall, copyable.length)} dari ${copyable.length} cabang` : "Menyalin");
        const fingerprints = Object.fromEntries(run.map((p) => [p.targetStoreId, p.preview!.fingerprint]));
        const answer = await props.copyAction({ ...request(run.map((p) => p.targetStoreId)), batchId, fingerprints });
        if (answer.error) {
          setError(answer.error);
          if (!all.length) return;
          break;
        }
        all.push(...(answer.results ?? []));
      }
    } finally {
      setBusy(null);
    }
    setResults(all);
    setStep("done");
    router.refresh();
  };

  const undoAll = async () => {
    setError("");
    const next: Record<string, { ok: boolean; text: string }> = { ...undone };
    setBusy("Membatalkan");
    try {
      for (const result of results) {
        if (!result.copyId || next[result.targetStoreId]?.ok) continue;
        const form = new FormData();
        form.set("copyId", result.copyId);
        const answer = await props.undoAction({}, form);
        next[result.targetStoreId] = answer.error ? { ok: false, text: answer.error } : { ok: true, text: "Dibatalkan" };
        setUndone({ ...next });
      }
    } finally {
      setBusy(null);
    }
    router.refresh();
  };

  const heading = step === "choose" ? "Salin ke cabang lain" : step === "check" ? "Periksa sebelum disalin" : null;
  const copiedCount = results.filter((r) => r.status === "copied").length;
  const allUndone = copiedCount > 0 && results.every((r) => r.status !== "copied" || undone[r.targetStoreId]?.ok);

  return (
    <section className="cabang-push" aria-labelledby={titleId} aria-busy={busy !== null}>
      {heading && (
        <h1 id={titleId} ref={headingRef} tabIndex={-1}>
          {heading}
        </h1>
      )}

      {step === "choose" && (
        <form
          className="cabang-push-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void check();
          }}
        >
          <label className="cabang-field">
            Dari
            <select value={source.id} onChange={(event) => router.replace(`${props.sourceHrefBase}${encodeURIComponent(event.target.value)}`)}>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="cabang-push-group">
            <legend>Ke cabang</legend>
            {targets.length > 5 && (
              <label className="cabang-search">
                <Search size={18} aria-hidden="true" />
                <span className="admin-visually-hidden">Cari cabang</span>
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari nama atau kode" />
              </label>
            )}
            {targets.length > 1 && (
              <label className="cabang-push-row cabang-push-all">
                <input
                  type="checkbox"
                  checked={visible.length > 0 && visible.every((t) => picked.has(t.id))}
                  onChange={(event) => setPicked(visible.reduce((set, t) => toggle(set, t.id, event.target.checked), picked))}
                />
                <span>{query.trim() ? `Pilih semua hasil (${visible.length})` : `Pilih semua (${targets.length})`}</span>
              </label>
            )}
            {visible.map((t) => (
              <label key={t.id} className="cabang-push-row">
                <input type="checkbox" checked={picked.has(t.id)} onChange={(event) => setPicked(toggle(picked, t.id, event.target.checked))} />
                <span>
                  {t.name}
                  <small> · {t.code}</small>
                </span>
              </label>
            ))}
            {!visible.length && <p className="admin-muted cabang-push-row">Tidak ada cabang dengan nama itu.</p>}
          </fieldset>

          <fieldset className="cabang-push-group">
            <legend>Yang disalin</legend>
            {groups.map((g) => (
              <label key={g.id} className="cabang-push-row" data-disabled={g.blocked ? "true" : undefined}>
                <input
                  type="checkbox"
                  checked={chosen.has(g.id)}
                  disabled={Boolean(g.blocked)}
                  onChange={(event) => setChosen(toggle(chosen, g.id, event.target.checked))}
                />
                <span>
                  {g.label}
                  <small>{g.blocked ?? g.help}</small>
                </span>
              </label>
            ))}
          </fieldset>

          {chosen.has("prices") && (
            <fieldset className="cabang-push-group">
              <legend>Harga khusus yang sudah ada di cabang tujuan</legend>
              <label className="cabang-push-row">
                <input type="radio" name="keep" checked={keep} onChange={() => setKeep(true)} />
                <span>
                  Pertahankan
                  <small>Harga yang cabang tujuan atur sendiri tetap. Yang belum punya harga sendiri mengikuti {shortName(source.name, [source, ...targets])}.</small>
                </span>
              </label>
              <label className="cabang-push-row">
                <input type="radio" name="keep" checked={!keep} onChange={() => setKeep(false)} />
                <span>Timpa dengan harga {shortName(source.name, [source, ...targets])}</span>
              </label>
            </fieldset>
          )}

          <p className="cabang-note">{neverCopied}</p>
          <p className="cabang-note">{menuShared}</p>
          <p className="admin-error" role="alert">
            {error}
          </p>
          <div className="cabang-submit">
            <button type="submit" className="admin-button" disabled={busy !== null || !picked.size || !chosen.size}>
              {busy && <ServingSpinner />} {busy ?? (picked.size ? `Lihat perubahan di ${picked.size} cabang` : "Pilih cabang tujuan")}
            </button>
          </div>
        </form>
      )}

      {step === "check" && (
        <div className="cabang-push-form">
          <p className="admin-muted">Hanya yang berubah yang ditampilkan. Yang sudah sama tidak disentuh.</p>
          <ul className="cabang-push-list">
            {previews.map((p, index) => {
              const name = nameOf.get(p.targetStoreId) ?? "";
              if (!p.preview) {
                return (
                  <li key={p.targetStoreId} className="cabang-push-card" style={{ "--i": index } as CSSProperties}>
                    <div className="cabang-push-head">
                      <strong>{name}</strong>
                      <span className="studio-chip" data-tone="danger">Tidak bisa disalin</span>
                    </div>
                    <p className="cabang-push-line">{p.error}</p>
                  </li>
                );
              }
              const changed = p.preview.groups.filter((g) => g.changed);
              const lines = changed.flatMap((g) => changeLines(g.before, g.after).map((line) => ({ ...line, group: g.group })));
              const problems = p.preview.groups.filter((g) => g.problem);
              return (
                <li key={p.targetStoreId} className="cabang-push-card" style={{ "--i": index } as CSSProperties}>
                  <div className="cabang-push-head">
                    <strong>{name}</strong>
                    {problems.length ? (
                      <span className="studio-chip" data-tone="danger">Tidak bisa disalin</span>
                    ) : (
                      <span className="studio-chip" data-tone={lines.length ? "primary" : undefined}>
                        {lines.length ? `${lines.length} perubahan` : "Sudah sama"}
                      </span>
                    )}
                  </div>
                  <ul>
                    {lines.map((line, i) => (
                      <li key={i} className="cabang-push-line">
                        {line.label && <span className="cabang-push-label">{line.label}</span>}
                        <s className="cabang-push-old">
                          <span className="admin-visually-hidden">sekarang </span>
                          {line.from}
                        </s>
                        <strong>
                          <span className="admin-visually-hidden">menjadi </span>
                          {line.to}
                        </strong>
                      </li>
                    ))}
                    {p.preview.kept.map((line, i) => (
                      <li key={`kept-${i}`} className="cabang-push-line">
                        <span>{line.replace(/ dipertahankan$/, "")}</span>
                        <span className="cabang-push-kept">Dipertahankan</span>
                      </li>
                    ))}
                    {problems.map((g) => (
                      <li key={`problem-${g.group}`} className="cabang-push-line cabang-push-problem">
                        <TriangleAlert size={16} aria-hidden="true" /> Cabang ini tidak disalin sama sekali. {g.label}: {g.problem} Perbaiki di{" "}
                        {source.name} dulu, atau jangan pilih {g.label.toLowerCase()}.
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
          {previews.length > 0 && (
            <ul className="cabang-push-summary" aria-label="Ringkasan">
              {copyable.length > 0 && (
                <li data-list="copied">
                  <strong>Disalin ke {copyable.length} cabang:</strong> {names(copyable)}
                </li>
              )}
              {refused.length > 0 && (
                <li data-list="refused">
                  <strong>Tidak bisa disalin ({refused.length}):</strong> {names(refused)}
                </li>
              )}
              {unchanged.length > 0 && (
                <li data-list="unchanged">
                  <strong>Tidak ada perubahan ({unchanged.length}):</strong> {names(unchanged)}
                </li>
              )}
            </ul>
          )}
          {moneyTargets.length > 0 && (
            <p className="studio-notice" data-tone="warning">
              <TriangleAlert size={16} aria-hidden="true" /> Pajak, biaya, metode bayar dan harga yang disalin berlaku untuk pesanan berikutnya di{" "}
              {moneyTargets.length > 3 ? `${moneyTargets.length} cabang yang disalin` : moneyTargets.join(", ")}.
            </p>
          )}
          {copyable.length > 0 ? (
            <p className="cabang-note">Bisa dibatalkan dari Riwayat selama belum ada perubahan lain di cabang itu.</p>
          ) : (
            <p className="admin-muted">Tidak ada yang perlu disalin.</p>
          )}
          <p className="admin-error" role="alert">
            {error}
          </p>
          <div className="cabang-push-actions">
            <button type="button" className="admin-button admin-button-quiet" onClick={() => setStep("choose")} disabled={busy !== null}>
              Ubah pilihan
            </button>
            {copyable.length > 0 && (
              <button type="button" className="admin-button" onClick={() => void copy()} disabled={busy !== null}>
                {busy && <ServingSpinner />} {busy ?? `Salin ke ${copyable.length} cabang`}
              </button>
            )}
          </div>
        </div>
      )}

      {step === "done" && (
        <div className="cabang-push-form">
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            {allUndone ? "Penyalinan dibatalkan" : copiedCount ? `Pengaturan ${shortName(source.name, [source, ...targets])} sudah dipakai di ${copiedCount} cabang` : "Tidak ada yang disalin"}
          </h1>
          {copiedCount > 0 && !allUndone && <p className="admin-muted">Pesanan berikutnya di cabang itu memakai pengaturan baru.</p>}
          <ul className="cabang-push-list">
            {results.map((r, index) => {
              const preview = previews.find((p) => p.targetStoreId === r.targetStoreId)?.preview;
              const lines = preview?.groups.filter((g) => g.changed).reduce((n, g) => n + changeLines(g.before, g.after).length, 0) ?? 0;
              const kept = preview?.kept.length ?? 0;
              const undo = undone[r.targetStoreId];
              // A refused undo is a failure, shown as one; a done undo reads like an unchanged store.
              const status = doneStatus(r.status, undo);
              return (
                <li key={r.targetStoreId} className="cabang-push-done" style={{ "--i": index } as CSSProperties}>
                  <span className="cabang-push-ok" data-status={status} aria-hidden="true">
                    {status === "failed" ? <TriangleAlert size={18} /> : <Check size={18} />}
                  </span>
                  <span>
                    <strong>{nameOf.get(r.targetStoreId)}</strong>
                    <small>
                      {undo
                        ? undo.ok
                          ? undo.text
                          : `Tidak bisa dibatalkan: ${undo.text}`
                        : r.status === "failed"
                          ? r.error
                          : r.status === "unchanged"
                            ? "Sudah sama, tidak diubah"
                            : `${lines} perubahan${kept ? ` · ${kept} harga khusus tetap` : ""}`}
                    </small>
                  </span>
                </li>
              );
            })}
          </ul>
          {copiedCount > 0 && <p className="cabang-note">Tercatat di Riwayat di bawah.</p>}
          <p className="admin-error" role="alert">
            {error}
          </p>
          <div className="cabang-push-actions">
            {copiedCount > 0 && !allUndone && (
              <button type="button" className="admin-button admin-button-quiet" onClick={() => void undoAll()} disabled={busy !== null}>
                {busy && <ServingSpinner />} {busy ?? "Batalkan penyalinan"}
              </button>
            )}
            <Link className="admin-button" href={props.doneHref}>
              Selesai
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}

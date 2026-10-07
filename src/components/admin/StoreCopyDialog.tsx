"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ArrowRight, CopyPlus, X } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { copyableGroups, nextCopyRevisions } from "@/lib/stores/store-copy";
import type { CopyPreview } from "@/server/stores/duplicate";
import type { ActionState } from "./action-state";

interface PreviewState {
  error?: string;
  preview?: CopyPreview;
  /** The source and groups this answer is for, so an error is not shown against a different choice. */
  request?: string;
}

/** The source and groups a choose form holds, as one comparable string. */
const selectionOf = (formData: FormData) => JSON.stringify([formData.get("sourceStoreId"), formData.getAll("groups")]);

export interface CopyGroupOption {
  id: string;
  label: string;
  help: string;
  money: boolean;
  /** Why this staff member cannot copy it, or null when they can. */
  blocked: string | null;
}

interface StoreCopyDialogProps {
  storeId: string;
  storeName: string;
  sources: { id: string; code: string; name: string }[];
  groups: CopyGroupOption[];
  neverCopied: string;
  previewAction: (state: PreviewState, formData: FormData) => Promise<PreviewState>;
  copyAction: (state: ActionState, formData: FormData) => Promise<ActionState>;
}

type Step = "choose" | "preview" | "done";

type CopyState = ActionState & { fingerprint?: string };

/**
 * "Salin dari toko lain": pick a source store and groups, read what changes, then copy. A native
 * modal dialog, so focus stays inside it, Escape closes it and focus returns to the opening button.
 */
export function StoreCopyDialog({ storeId, storeName, sources, groups, neverCopied, previewAction, copyAction }: StoreCopyDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const [step, setStep] = useState<Step>("choose");
  const [selection, setSelection] = useState("");
  // Each step follows its own action's answer, set inside the action's transition.
  const [previewState, preview, previewPending] = useActionState<PreviewState, FormData>(async (state, formData) => {
    const next = await previewAction(state, formData);
    if (next.preview) setStep("preview");
    return { ...next, request: selectionOf(formData) };
  }, {});
  const [copyState, copy, copyPending] = useActionState<CopyState, FormData>(async (state, formData) => {
    const next = await copyAction(state, formData);
    if (next.saved) setStep("done");
    // Kept with the preview it answered, so a newer preview does not show an old refusal.
    return { ...next, fingerprint: String(formData.get("fingerprint") ?? "") };
  }, {});
  // The preview a confirm belongs to, and which groups it actually changed, for the result message.
  const shown = previewState.preview;
  const changed = shown?.groups.filter((g) => g.changed) ?? [];
  const blocked = shown?.groups.some((g) => g.problem) ?? false;
  // What the confirm would copy: a group with a problem is never written.
  const copyable = copyableGroups(changed);

  useEffect(() => {
    if (dialogRef.current?.open) headingRef.current?.focus();
  }, [step]);

  const router = useRouter();
  const pathname = usePathname();
  // The store page's forms keep what they were first given; `disalin` makes the page render the copied
  // sections again with the copied data, so a later save cannot send the old values back. Sections this
  // copy did not touch, including ones an earlier copy did, keep whatever staff were typing.
  const onClose = () => {
    if (step !== "done") return;
    const current = new URLSearchParams(window.location.search).get("disalin");
    const revisions = nextCopyRevisions(current, changed.map((g) => g.group), String(copyState.saved ?? 0));
    router.replace(`${pathname}?disalin=${encodeURIComponent(revisions)}`, { scroll: false });
  };

  const open = () => {
    setStep("choose");
    dialogRef.current?.showModal();
  };
  const close = () => dialogRef.current?.close();

  // Submitted through a transition, not `<form action>`, so a refused preview keeps the staff member's choices.
  const submit = (action: (formData: FormData) => void) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (action === preview) setSelection(selectionOf(formData));
    startTransition(() => action(formData));
  };

  return (
    <>
      <button type="button" className="admin-button admin-button-quiet" onClick={open}>
        <CopyPlus size={18} aria-hidden="true" /> Salin dari toko lain
      </button>
      <dialog ref={dialogRef} className="studio-copy-dialog" aria-labelledby={titleId} onClose={onClose}>
        <div className="studio-copy-head">
          <h2 id={titleId} ref={headingRef} tabIndex={-1}>
            {step === "choose" ? "Salin dari toko lain" : step === "preview" ? "Periksa perubahan" : "Selesai disalin"}
          </h2>
          <button type="button" className="studio-copy-close" onClick={close} aria-label="Tutup">
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <form
          className="studio-copy-body"
          hidden={step !== "choose"}
          onSubmit={submit(preview)}
          onChange={(event) => setSelection(selectionOf(new FormData(event.currentTarget)))}
          aria-busy={previewPending}
        >
          <input type="hidden" name="storeId" value={storeId} />
          <p className="admin-muted">Pengaturan yang dipilih di {storeName} diganti dengan milik toko sumber. Anda melihat perubahannya dulu sebelum menyalin.</p>
          <fieldset>
            <legend>Salin dari</legend>
            <div className="studio-choice-list">
              {sources.map((source, index) => (
                <label key={source.id} className="studio-choice">
                  <input type="radio" name="sourceStoreId" value={source.id} defaultChecked={index === 0} required />
                  <span>
                    <strong>{source.name}</strong>
                    <small>Kode {source.code}</small>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Bagian yang disalin</legend>
            <div className="studio-choice-list">
              {groups.map((group) => (
                <label key={group.id} className="studio-choice" data-disabled={group.blocked ? "true" : undefined}>
                  <input type="checkbox" name="groups" value={group.id} defaultChecked={!group.blocked} disabled={Boolean(group.blocked)} />
                  <span>
                    <strong>{group.label}</strong>
                    <small>{group.blocked ?? group.help}</small>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="studio-copy-note">{neverCopied}</p>
          <p className="admin-error" role="status" aria-live="polite">{step === "choose" && previewState.request === selection ? (previewState.error ?? "") : ""}</p>
          <div className="studio-copy-actions">
            <button type="button" className="admin-button admin-button-quiet" onClick={close}>Batal</button>
            <button type="submit" className="admin-button" disabled={previewPending}>
              {previewPending && <ServingSpinner />} Lihat perubahan
            </button>
          </div>
        </form>

        {step === "preview" && shown && (
          <form className="studio-copy-body" onSubmit={submit(copy)} aria-busy={copyPending}>
            <input type="hidden" name="storeId" value={storeId} />
            <input type="hidden" name="sourceStoreId" value={shown.source.id} />
            <input type="hidden" name="fingerprint" value={shown.fingerprint} />
            {shown.groups.map((g) => (
              <input key={g.group} type="hidden" name="groups" value={g.group} />
            ))}
            <p className="studio-copy-route">
              <strong>{shown.source.name}</strong>
              <ArrowRight size={16} aria-hidden="true" />
              <span className="admin-visually-hidden">ke</span>
              <strong>{shown.target.name}</strong>
            </p>
            <ul className="studio-copy-groups">
              {shown.groups.map((g, index) => (
                <li key={g.group} className="studio-copy-group" data-changed={g.changed} style={{ "--i": index } as CSSProperties}>
                  <div className="studio-copy-group-head">
                    <strong>{g.label}</strong>
                    <span className="studio-chip" data-tone={g.changed ? "primary" : undefined}>{g.changed ? "Berubah" : "Sudah sama"}</span>
                  </div>
                  {g.changed && (
                    <div className="studio-copy-diff">
                      <div>
                        <span className="studio-copy-diff-label">Sekarang</span>
                        <ul>{g.before.map((line, i) => <li key={i}>{line}</li>)}</ul>
                      </div>
                      <div>
                        <span className="studio-copy-diff-label">Setelah disalin</span>
                        <ul>{g.after.map((line, i) => <li key={i}>{line}</li>)}</ul>
                      </div>
                    </div>
                  )}
                  {g.problem && (
                    <p className="studio-copy-problem">
                      Tidak bisa disalin: {g.problem} Perbaiki di {shown.source.name} dulu, atau jangan pilih bagian ini.
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {changed.some((g) => g.money) && (
              <p className="studio-copy-warning" role="note">
                Pajak, biaya, metode bayar dan harga yang disalin berlaku untuk pesanan berikutnya di {shown.target.name}.
              </p>
            )}
            {changed.length === 0 && <p className="admin-muted">Semua bagian sudah sama dengan {shown.source.name}. Tidak ada yang perlu disalin.</p>}
            <p className="admin-error" role="status" aria-live="polite">{copyState.fingerprint === shown.fingerprint ? (copyState.error ?? "") : ""}</p>
            <div className="studio-copy-actions">
              <button type="button" className="admin-button admin-button-quiet" onClick={() => setStep("choose")}>Kembali</button>
              <button type="submit" className="admin-button" disabled={copyPending || copyable.length === 0 || blocked}>
                {copyPending && <ServingSpinner />} Salin {copyable.length} bagian
              </button>
            </div>
          </form>
        )}

        {step === "done" && shown && (
          <div className="studio-copy-body">
            <p role="status">
              {changed.map((g) => g.label).join(", ")} dari {shown.source.name} sudah disalin ke {shown.target.name}.
            </p>
            <div className="studio-copy-actions">
              <button type="button" className="admin-button" onClick={close}>Tutup</button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}

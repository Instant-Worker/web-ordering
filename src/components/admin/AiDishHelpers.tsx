"use client";

import { useActionState, useEffect, useId } from "react";
import { ActionForm, SubmitButton } from "./ActionForm";
import type { ActionState } from "./action-state";

interface DescriptionState {
  error?: string;
  description?: string;
  at?: number;
}

/**
 * Fills the dish form's description textarea with an AI draft. Nothing is saved until the owner
 * presses "Simpan detail", so the draft can be edited or discarded.
 */
export function AiDescribeButton({ action, textareaId }: { action: () => Promise<DescriptionState>; textareaId: string }) {
  const [state, run, pending] = useActionState<DescriptionState>(action, {});
  const messageId = useId();

  useEffect(() => {
    if (!state.description) return;
    const textarea = document.getElementById(textareaId) as HTMLTextAreaElement | null;
    if (!textarea) return;
    textarea.value = state.description;
    textarea.focus();
  }, [state.description, state.at, textareaId]);

  return (
    <div className="admin-ai admin-span">
      <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => run()}>
        {pending ? "AI sedang menulis…" : "Tulis deskripsi dengan AI"}
      </button>
      <p id={messageId} role="status" aria-live="polite" className={state.error ? "admin-error" : "admin-muted"}>
        {state.error ?? (state.description ? "Draf dari AI. Periksa, ubah bila perlu, lalu klik Simpan detail." : "")}
      </p>
    </div>
  );
}

interface SuggestedGroup {
  name: string;
  minSelect: number;
  maxSelect: number;
  options: string[];
}

function rule(group: SuggestedGroup): string {
  if (group.minSelect === 0) return group.maxSelect === 1 ? "opsional, pilih 1" : `opsional, sampai ${group.maxSelect}`;
  return group.minSelect === group.maxSelect ? `wajib pilih ${group.minSelect}` : `pilih ${group.minSelect}-${group.maxSelect}`;
}

/** Asks the AI for customization groups and lets the owner add each one. Extra prices start at Rp0. */
export function AiSuggestions({
  suggestAction,
  addAction,
}: {
  suggestAction: () => Promise<{ error?: string; groups?: SuggestedGroup[] }>;
  addAction: (state: ActionState, formData: FormData) => Promise<ActionState>;
}) {
  const [state, run, pending] = useActionState<{ error?: string; groups?: SuggestedGroup[] }>(suggestAction, {});

  return (
    <div className="admin-ai">
      <button type="button" className="admin-button admin-button-quiet" disabled={pending} onClick={() => run()}>
        {pending ? "AI sedang berpikir…" : "Sarankan kustomisasi dengan AI"}
      </button>
      <p role="status" aria-live="polite" className={state.error ? "admin-error" : "admin-muted"}>
        {state.error ?? (state.groups ? "Saran AI. Tambahkan yang cocok; tambahan harga diisi sendiri sesudahnya." : "")}
      </p>
      {state.groups && (
        <ul className="admin-list admin-list-plain">
          {state.groups.map((group) => (
            <li key={group.name}>
              <ActionForm action={addAction} className="admin-form-row" aria-label={`Saran grup ${group.name}`}>
                <span>
                  <strong>{group.name}</strong> <span className="admin-muted">({rule(group)})</span>: {group.options.join(", ")}
                </span>
                <input type="hidden" name="name" value={group.name} />
                <input type="hidden" name="minSelect" value={group.minSelect} />
                <input type="hidden" name="maxSelect" value={group.maxSelect} />
                {group.options.map((option) => (
                  <input key={option} type="hidden" name="options" value={option} />
                ))}
                <SubmitButton variant="quiet" aria-label={`Tambahkan grup ${group.name}`}>
                  Tambahkan
                </SubmitButton>
              </ActionForm>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

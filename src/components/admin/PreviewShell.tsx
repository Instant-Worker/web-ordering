"use client";

import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Eye, X } from "lucide-react";
import { motionDuration, prefersReducedMotion } from "@/lib/motion";
import type { GuestLook } from "@/server/brand/guest-look";

/** A form's fields as it would submit them, repeated names kept and disabled fields included so read-only staff still get a preview. */
export function formEntries(form: HTMLFormElement): [string, string][] {
  const entries: [string, string][] = [];
  for (const element of Array.from(form.elements)) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement)) continue;
    if (!element.name) continue;
    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio") && !element.checked) continue;
    if (element instanceof HTMLInputElement && (element.type === "submit" || element.type === "button" || element.type === "file")) continue;
    entries.push([element.name, element.value]);
  }
  return entries;
}

/** The --tenant-* and --brand-* variables Servana Order sets for this merchant (ADR-023). */
export function guestStyle(look: GuestLook): CSSProperties {
  return {
    "--tenant-primary": look.theme.primary,
    "--tenant-primary-strong": look.theme.primaryStrong,
    "--tenant-accent": look.theme.accent,
    "--tenant-canvas": look.theme.canvas,
    "--tenant-surface": look.theme.surface,
    "--tenant-ink": look.theme.ink,
    "--tenant-muted-ink": look.theme.mutedInk,
    ...look.brand.cssVars,
  } as CSSProperties;
}

export function Segments<T extends string>({
  label,
  name,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  name: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: (value: T) => boolean;
}) {
  return (
    <fieldset className="studio-preview-control">
      <legend>{label}</legend>
      <div className="studio-segments">
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled?.(option.value)}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * A Studio page with a live preview of Servana Order beside it. It reads the page's forms once per
 * frame on every edit (`onRead`), so the preview follows what staff type before they save. On a
 * desktop the preview is a sticky column; on a phone "Lihat preview" opens it as a sheet.
 */
export function PreviewShell({
  onRead,
  lead,
  controls,
  phone,
  notes,
  tabs,
  children,
}: {
  onRead: (forms: HTMLFormElement[]) => void;
  lead: string;
  controls?: ReactNode;
  phone: ReactNode;
  notes?: string[];
  /**
   * Below 1280 px, show the editor and the guest view as two tabs (the item editor's "Lihat seperti
   * tamu") instead of a "Lihat preview" sheet. Names the editor tab.
   */
  tabs?: { edit: string; guest: string };
  children: ReactNode;
}) {
  const tabsId = useId();
  const [tab, setTab] = useState<"edit" | "guest">("edit");
  const mainRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const [sheet, setSheet] = useState<"closed" | "open" | "closing">("closed");

  // One read per frame however many input, change and click events arrive in it.
  const frameRef = useRef<number | null>(null);
  const readForms = useCallback(() => {
    frameRef.current = null;
    onRead(Array.from(mainRef.current?.querySelectorAll("form") ?? []));
  }, [onRead]);

  // A click can change a form without an input event (a setting switched back to the default).
  const scheduleRead = useCallback(() => {
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(readForms);
  }, [readForms]);

  // After a save the server sends the saved data again; read the forms as they now stand.
  useEffect(() => {
    scheduleRead();
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [scheduleRead]);

  const close = useCallback(() => {
    if (prefersReducedMotion()) {
      setSheet("closed");
      return;
    }
    setSheet("closing");
    window.setTimeout(() => setSheet("closed"), motionDuration.base);
  }, []);

  // The sheet holds focus while open, closes on Escape wherever focus is, and gives focus back to the button.
  useEffect(() => {
    if (sheet !== "open") return;
    const node = sheetRef.current;
    const opener = openerRef.current;
    const focusables = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? [],
      ).filter((element) => element.offsetParent !== null);
    node?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus that lands outside the sheet (a click on the page behind, a script) is brought back.
    const onFocusIn = (event: FocusEvent) => {
      if (node && event.target instanceof Node && !node.contains(event.target)) focusables()[0]?.focus();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      } else if (event.key === "Tab") {
        const list = focusables();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      document.body.style.overflow = previousOverflow;
      opener?.focus();
    };
  }, [sheet, close]);

  // Widening the window past the phone layout turns the sheet back into a column.
  useEffect(() => {
    if (sheet === "closed") return;
    const query = window.matchMedia("(min-width: 1280px)");
    const onChange = () => query.matches && setSheet("closed");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [sheet]);

  const modal = sheet !== "closed";
  const tabKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? "edit" : event.key === "End" ? "guest" : tab === "edit" ? "guest" : "edit";
    setTab(next);
    document.getElementById(`${tabsId}-${next}`)?.focus();
  };

  return (
    <div className="studio-preview-layout" data-tabs={tabs ? "" : undefined}>
      {tabs ? (
        <div role="tablist" aria-label="Tampilan" className="studio-preview-tabs" onKeyDown={tabKeys}>
          {(["edit", "guest"] as const).map((value) => (
            <button
              key={value}
              id={`${tabsId}-${value}`}
              type="button"
              role="tab"
              aria-selected={tab === value}
              aria-controls={`${tabsId}-${value}-panel`}
              tabIndex={tab === value ? 0 : -1}
              onClick={() => setTab(value)}
            >
              {value === "edit" ? tabs.edit : tabs.guest}
            </button>
          ))}
        </div>
      ) : null}
      <div
        ref={mainRef}
        id={tabs ? `${tabsId}-edit-panel` : undefined}
        role={tabs ? "tabpanel" : undefined}
        aria-labelledby={tabs ? `${tabsId}-edit` : undefined}
        data-tab-hidden={tabs && tab !== "edit" ? "" : undefined}
        className="studio-preview-main"
        onInput={scheduleRead}
        onChange={scheduleRead}
        onClick={scheduleRead}
      >
        <button ref={openerRef} type="button" className="admin-button studio-preview-open" aria-haspopup="dialog" onClick={() => setSheet("open")}>
          <Eye size={18} aria-hidden="true" /> Lihat preview
        </button>
        {children}
      </div>
      {modal ? <div className="studio-preview-scrim" data-state={sheet} onClick={close} aria-hidden="true" /> : null}
      <aside
        ref={sheetRef}
        id={tabs ? `${tabsId}-guest-panel` : undefined}
        className="studio-preview"
        data-state={sheet}
        data-tab-hidden={tabs && tab !== "guest" ? "" : undefined}
        aria-labelledby="judul-preview"
        role={modal ? "dialog" : undefined}
        aria-modal={modal || undefined}
      >
        <header className="studio-preview-head">
          <div>
            <p className="studio-eyebrow">Pratinjau langsung</p>
            <h2 id="judul-preview">{tabs ? tabs.guest : "Yang dilihat tamu"}</h2>
          </div>
          <button type="button" className="admin-button admin-button-quiet studio-preview-close" onClick={close} aria-label="Tutup preview" data-autofocus>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <p className="admin-muted studio-preview-lead">{lead}</p>
        {controls ? <div className="studio-preview-controls">{controls}</div> : null}
        {phone}
        {notes?.length ? (
          <ul className="studio-preview-notes" aria-live="polite">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
      </aside>
    </div>
  );
}

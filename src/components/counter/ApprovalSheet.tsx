"use client";

import { PasswordInput } from "@/components/ui/PasswordInput";
import { ServingSpinner } from "@/components/motion/ServingLoader";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CounterApiError } from "@/lib/counter/api";
import { useCounter } from "./CounterProvider";
import { Sheet } from "./Sheet";
import { useResource } from "./useResource";
import { timeOf } from "./format";

/*
 * "Butuh izin manajer" (#158, ADR-057, design vd-1). The server decides when a change needs a manager:
 * a cashier without the permission, a discount over the store's limit, or money going back. The app
 * sends the change, and when the answer is `approval_required` it asks the manager on duty to pick
 * their name and type their PIN on this device, then sends the same change again with the approval.
 */

export type ApprovalAction = "void" | "cancel" | "discount";

export interface ApprovalAsk {
  action: ApprovalAction;
  /** With `newOrder`, the id the app made for the order it is about to send (#281). */
  orderId: string;
  newOrder?: boolean;
  /** With `newOrder`: the cart subtotal the manager approves the discount against. */
  subtotal?: number;
  reason: string;
  /** What is being approved, said to the manager ("1× Croissant", "Batalkan pesanan A012"). */
  summary: string;
  lines?: { itemId: string; qty: number }[];
  amount?: number;
  percent?: string;
}

interface Approver {
  membershipId: string;
  name: string;
  roleName: string;
  lockedUntil: string | null;
}

const PIN_LENGTH = 6;

/** The server's "ask a manager" answer, or null for any other refusal. */
export function approvalMessage(error: unknown): string | null {
  return error instanceof CounterApiError && error.code === "forbidden" && error.details?.reason === "approval_required" ? error.message : null;
}

/**
 * `run(ask, send)` sends a change; when a manager is needed it shows the PIN sheet (render `sheet` in
 * place of the screen) and sends again with the approval. Resolves undefined when it was refused or
 * the cashier went back; other refusals are shown as a notice.
 */
export function useApproval(): {
  sheet: ReactNode;
  run: <T>(ask: ApprovalAsk, send: (approvalId?: string) => Promise<T>) => Promise<T | undefined>;
  /** Shows the PIN sheet for a refusal the caller already has; the approval id, or null if the cashier went back. */
  ask: (ask: ApprovalAsk, why: string) => Promise<string | null>;
} {
  const { attempt } = useCounter();
  const [pending, setPending] = useState<{ ask: ApprovalAsk; why: string; resolve: (id: string | null) => void } | null>(null);

  const run = useCallback(
    async <T,>(ask: ApprovalAsk, send: (approvalId?: string) => Promise<T>): Promise<T | undefined> => {
      const asked: { why: string | null } = { why: null };
      const first = await attempt(async () => {
        try {
          return { value: await send() };
        } catch (error) {
          asked.why = approvalMessage(error);
          if (asked.why) return null;
          throw error;
        }
      });
      if (first) return first.value;
      const why = asked.why;
      if (!why) return undefined;
      const approvalId = await new Promise<string | null>((resolve) => setPending({ ask, why, resolve }));
      setPending(null);
      if (!approvalId) return undefined;
      return attempt(() => send(approvalId));
    },
    [attempt],
  );

  const askManager = useCallback(async (ask: ApprovalAsk, why: string) => {
    const approvalId = await new Promise<string | null>((resolve) => setPending({ ask, why, resolve }));
    setPending(null);
    return approvalId;
  }, []);

  const sheet = pending ? <ApprovalSheet ask={pending.ask} why={pending.why} onDone={pending.resolve} /> : null;
  return { sheet, run, ask: askManager };
}

/** How often the PIN sheet rechecks who is still locked. */
export const APPROVER_TICK_MS = 30_000;

function ApprovalSheet({ ask, why, onDone }: { ask: ApprovalAsk; why: string; onDone: (approvalId: string | null) => void }) {
  const { client, snapshot } = useCounter();
  const { data, reload } = useResource<{ approvers: Approver[] }>(`approvers?action=${ask.action}`);
  const [managerId, setManagerId] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  // The clock moves while the sheet is open, so a manager's lock lifts on time (review of #236).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), APPROVER_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const approvers = data?.approvers ?? null;
  const open = (a: Approver) => !a.lockedUntil || new Date(a.lockedUntil).getTime() <= now;
  const chosen = managerId ?? (approvers?.filter(open).length === 1 ? approvers.find(open)!.membershipId : null);

  async function check(full: string) {
    if (!chosen || full.length !== PIN_LENGTH || checking) return;
    setChecking(true);
    setProblem(null);
    try {
      const approval = await client.send<{ approvalId: string }>("POST", "approvals", {
        action: ask.action,
        orderId: ask.orderId,
        ...(ask.newOrder ? { newOrder: true, subtotal: ask.subtotal } : {}),
        managerId: chosen,
        pin: full,
        reason: ask.reason,
        ...(ask.lines ? { lines: ask.lines } : {}),
        ...(ask.amount !== undefined ? { amount: ask.amount } : {}),
        ...(ask.percent !== undefined ? { percent: ask.percent } : {}),
      });
      onDone(approval.approvalId);
    } catch (error) {
      setPin("");
      setProblem(error instanceof Error ? error.message : String(error));
      if (error instanceof CounterApiError && error.details?.reason === "locked") {
        setNow(Date.now());
        reload();
      }
    } finally {
      setChecking(false);
    }
  }

  const type = (next: string) => {
    const digits = next.replace(/\D/g, "").slice(0, PIN_LENGTH);
    setPin(digits);
    if (digits.length === PIN_LENGTH) void check(digits);
  };

  return (
    <Sheet
      title="Butuh izin manajer"
      onClose={() => onDone(null)}
      footer={
        <>
          <button type="button" className="c-btn c-btn-ghost" onClick={() => onDone(null)}>
            Kembali
          </button>
          <button type="button" className="c-btn c-btn-primary c-btn-xl" disabled={!chosen || pin.length !== PIN_LENGTH || checking} onClick={() => void check(pin)}>
            {checking ? <ServingSpinner /> : null}
            Setujui
          </button>
        </>
      }
    >
      <p className="c-void-head">
        <strong>{ask.summary}</strong>
        <span>
          {why} {snapshot?.cashier.name ?? "Kasir"} meminta izin. Manajer yang bertugas memasukkan PIN di tablet ini.
        </span>
      </p>
      {approvers === null ? (
        <p className="c-muted" aria-live="polite">
          Memuat manajer…
        </p>
      ) : approvers.length === 0 ? (
        <div className="c-alert c-alert-warning" role="alert">
          <h3>Belum ada PIN manajer</h3>
          <p>Minta owner mengatur di Studio, di Staf &amp; izin › PIN persetujuan.</p>
        </div>
      ) : (
        <fieldset className="c-reasons">
          <legend>Manajer</legend>
          <div className="c-methods c-choices" role="radiogroup" aria-label="Manajer">
            {approvers.map((a) => (
              <button
                key={a.membershipId}
                type="button"
                role="radio"
                aria-checked={chosen === a.membershipId}
                className="c-option"
                disabled={!open(a) || checking}
                onClick={() => {
                  setManagerId(a.membershipId);
                  setProblem(null);
                }}
              >
                <span className="c-option-name">{a.name}</span>
                <span className="c-option-price">{open(a) ? a.roleName : `Terkunci sampai ${timeOf(a.lockedUntil, tz)}`}</span>
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {approvers && approvers.length > 0 ? (
        <>
          <label className="c-field">
            <span id="approval-pin-label">PIN manajer ({PIN_LENGTH} angka)</span>
            <PasswordInput
              what="PIN"
              aria-labelledby="approval-pin-label"
              className="c-input c-input-big c-pin-input"
              inputMode="numeric"
              autoComplete="off"
              maxLength={PIN_LENGTH}
              value={pin}
              disabled={!chosen || checking}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? "pin-problem" : undefined}
              onChange={(e) => type(e.target.value)}
            />
          </label>
          {problem ? (
            <p id="pin-problem" className="c-error" role="alert">
              {problem}
            </p>
          ) : null}
          <div className="c-keypad" aria-label="Papan angka PIN">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((key, i) =>
              key === "" ? (
                <span key={i} aria-hidden="true" />
              ) : (
                <button
                  key={key}
                  type="button"
                  className="c-key"
                  disabled={!chosen || checking}
                  aria-label={key === "⌫" ? "Hapus angka" : `Angka ${key}`}
                  onClick={() => type(key === "⌫" ? pin.slice(0, -1) : pin + key)}
                >
                  {key}
                </button>
              ),
            )}
          </div>
        </>
      ) : null}
    </Sheet>
  );
}

"use client";

import { useState, type CSSProperties } from "react";
import type { ServiceRequestView } from "@/lib/counter/types";
import { useCounter } from "./CounterProvider";
import { timeOf } from "./format";
import { IconBell, IconReceipt } from "./icons";

/*
 * Guests calling from their tables (issue #103), above every Counter screen: the table, what it wants,
 * since when, and "Selesai" once someone has gone. The list is read from the server, so it is the same
 * on every till and after a reload.
 */

const LABEL = { call_waiter: "Panggil pelayan", request_bill: "Minta bill" } as const;

export function ServiceRequests() {
  const { serviceRequests, resolveServiceRequest, snapshot } = useCounter();
  const [busy, setBusy] = useState<string | null>(null);
  if (!serviceRequests.length) return null;
  const tz = snapshot?.store.timezone ?? "Asia/Jakarta";
  const canResolve = snapshot?.cashier.permissions.includes("table.manage") ?? false;

  async function done(request: ServiceRequestView) {
    setBusy(request.id);
    try {
      await resolveServiceRequest(request);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="c-service" aria-labelledby="c-service-title">
      <h2 id="c-service-title" className="c-service-title">
        <IconBell width={20} height={20} />
        Panggilan meja <span className="c-service-count">{serviceRequests.length}</span>
      </h2>
      <ul className="c-service-list">
        {serviceRequests.map((request, i) => {
          const Icon = request.type === "call_waiter" ? IconBell : IconReceipt;
          return (
            <li key={request.id} className="c-service-item" data-type={request.type} style={{ "--i": i } as CSSProperties}>
              <span className="c-service-table" aria-hidden="true">
                {request.table.code}
              </span>
              <span className="c-service-main">
                <strong>
                  <span className="c-visually-hidden">Meja {request.table.code}: </span>
                  <Icon width={18} height={18} />
                  {LABEL[request.type]}
                </strong>
                <small>
                  {request.table.area ? `${request.table.area} · ` : ""}sejak {timeOf(request.requestedAt, tz)}
                  {request.requestCount > 1 ? ` · dipanggil ${request.requestCount}×` : ""}
                </small>
                {request.guestNote ? <small>Pesan terakhir: “{request.guestNote}”</small> : null}
              </span>
              {canResolve ? (
                <button
                  type="button"
                  className="c-btn c-btn-primary"
                  disabled={busy === request.id}
                  onClick={() => void done(request)}
                  aria-label={`Selesai: meja ${request.table.code}, ${LABEL[request.type].toLowerCase()}`}
                >
                  Selesai
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

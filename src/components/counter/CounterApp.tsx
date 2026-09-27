"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import { useEffect, useMemo, useState, type ComponentType, type SVGProps } from "react";
import { track } from "@/lib/telemetry/browser";
import { brandVars, readBrand } from "@/lib/counter/brand";
import { CounterProvider, useCounter } from "./CounterProvider";
import { OpenShiftScreen, PairScreen, SignInScreen } from "./Gates";
import { OrdersScreen } from "./OrdersScreen";
import { PosScreen } from "./PosScreen";
import { PrintCenter, jobLabel } from "./PrintCenter";
import { ShiftScreen } from "./ShiftScreen";
import { TablesScreen } from "./TablesScreen";
import { IconAlert, IconLogout, IconOrders, IconPrinter, IconSell, IconShift, IconTables } from "./icons";

type Tab = "sell" | "orders" | "tables" | "prints" | "shift";

const TABS: { id: Tab; label: string; title: string; icon: ComponentType<SVGProps<SVGSVGElement>> }[] = [
  { id: "sell", label: "Jual", title: "Jual", icon: IconSell },
  { id: "orders", label: "Pesanan", title: "Pesanan", icon: IconOrders },
  { id: "tables", label: "Meja", title: "Meja", icon: IconTables },
  { id: "prints", label: "Printer", title: "Printer", icon: IconPrinter },
  { id: "shift", label: "Shift", title: "Shift", icon: IconShift },
];

export function CounterApp() {
  return (
    <CounterProvider>
      <Root />
    </CounterProvider>
  );
}

function Root() {
  const { phase, snapshot, notices } = useCounter();
  const brand = useMemo(() => readBrand(snapshot?.brand), [snapshot?.brand]);

  return (
    <div className="counter" style={brandVars(brand)}>
      {phase === "boot" ? (
        <div className="c-boot">
          <ServingLoader scene="cloche" size="lg" label="Menyiapkan Servana Counter…" />
        </div>
      ) : phase === "pair" ? (
        <PairScreen />
      ) : phase === "signin" ? (
        <SignInScreen />
      ) : (
        <Frame brandName={brand.name} markUrl={brand.markUrl} />
      )}
      <div className="c-notices" role="status" aria-live="polite">
        {notices.map((n) => (
          <div key={n.id} className={`c-notice c-notice-${n.tone}`}>
            {n.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function Frame({ brandName, markUrl }: { brandName: string | null; markUrl: string | null }) {
  const { snapshot, online, live, alerts, signOut } = useCounter();
  const [tab, setTab] = useState<Tab>("sell");
  useEffect(() => track("counter.screen_viewed", { screen: "sell" }), []);
  const openTab = (next: Tab) => {
    if (next !== tab) track("counter.screen_viewed", { screen: next });
    setTab(next);
  };
  if (!snapshot) return null;

  const tabs = TABS.filter((t) => t.id !== "tables" || snapshot.tables.length > 0);
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];
  const urgent = alerts.filter((a) => a.kind !== "warning");
  const top = alerts[0];
  const name = brandName ?? snapshot.store.merchant.name;

  return (
    <div className="c-frame">
      <nav className="c-rail" aria-label="Menu utama">
        <div className="c-rail-brand" aria-hidden="true">
          {markUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={markUrl} alt="" />
          ) : (
            name.slice(0, 1)
          )}
        </div>
        {tabs.map((t) => (
          <button key={t.id} type="button" className="c-rail-item" aria-current={t.id === current.id ? "page" : undefined} onClick={() => openTab(t.id)}>
            <t.icon />
            {t.label}
            {t.id === "prints" && alerts.length ? (
              <span className={`c-badge${urgent.length ? "" : " c-badge-warn"}`} aria-label={`${alerts.length} masalah cetak`}>
                {alerts.length}
              </span>
            ) : null}
          </button>
        ))}
        <span className="c-rail-spacer" />
        <button type="button" className="c-rail-item c-rail-signout" onClick={() => void signOut()}>
          <IconLogout />
          Keluar
        </button>
      </nav>
      <div className="c-main">
        <header className="c-topbar">
          <h1>{current.title}</h1>
          <div className="c-topbar-meta">
            <span className="c-topbar-store">{snapshot.store.name}</span>
            <span className="c-topbar-cashier">{snapshot.cashier.name}</span>
            <span
              className={`c-pill ${!online ? "c-pill-bad" : live === "live" ? "c-pill-ok" : "c-pill-warn"}`}
              role="status"
              title={online && live !== "live" ? "Sambungan langsung terputus. Pesanan baru dicek setiap 30 detik." : undefined}
            >
              <span className="c-live-dot" aria-hidden="true" />
              {!online ? "Offline" : live === "live" ? "Online" : "Online · cek berkala"}
            </span>
          </div>
        </header>
        {top && current.id !== "prints" ? (
          <div className={`c-print-banner c-print-banner-${top.kind}`} role={top.kind === "warning" ? "status" : "alert"}>
            <IconAlert width={24} height={24} aria-hidden="true" />
            <p>
              <strong>{top.kind === "decision" ? `Cek ${jobLabel(top.jobType).toLowerCase()}: sudah tercetak?` : top.error.title}</strong>
              <small>
                {jobLabel(top.jobType)} · {top.printerName}
                {alerts.length > 1 ? ` · ${alerts.length - 1} masalah lain` : ""}
              </small>
            </p>
            <button type="button" className="c-btn c-btn-ghost" onClick={() => openTab("prints")}>
              Lihat
            </button>
          </div>
        ) : null}
        <main className="c-screen" key={current.id}>
          {current.id === "sell" ? snapshot.shift ? <PosScreen /> : <OpenShiftScreen /> : null}
          {current.id === "orders" ? <OrdersScreen /> : null}
          {current.id === "tables" ? <TablesScreen /> : null}
          {current.id === "prints" ? <PrintCenter /> : null}
          {current.id === "shift" ? <ShiftScreen /> : null}
        </main>
      </div>
    </div>
  );
}

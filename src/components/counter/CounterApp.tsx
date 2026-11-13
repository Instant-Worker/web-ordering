"use client";

import { ServingLoader } from "@/components/motion/ServingLoader";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type SVGProps,
} from "react";
import { track } from "@/lib/telemetry/browser";
import { brandVars, readBrand } from "@/lib/counter/brand";
import { ClosedTodayBanner } from "./ClosedTodayBanner";
import { CounterProvider, useCounter } from "./CounterProvider";
import {
  OpenShiftScreen,
  PairScreen,
  SetupScreen,
  SignInScreen,
} from "./Gates";
import { OrdersScreen } from "./OrdersScreen";
import { PosScreen } from "./PosScreen";
import { LateBanner } from "./LateBanner";
import { ManageScreen } from "./ManageScreen";
import { jobLabel } from "./PrintCenter";
import { ShiftScreen } from "./ShiftScreen";
import {
  IconAlert,
  IconCalendar,
  IconManage,
  IconOrders,
  IconRefresh,
  IconSell,
  IconSettings,
  IconShift,
  IconWifiOff,
} from "./icons";
import { ReservationsScreen } from "./ReservationsScreen";
import { SettingsScreen } from "./SettingsScreen";
import { ServiceRequests } from "./ServiceRequests";
import { PULL_THRESHOLD, usePullToRefresh } from "./usePullToRefresh";
import { useResource } from "./useResource";
import type { ManualRefundView } from "@/lib/counter/types";

type Tab = "sell" | "orders" | "reservations" | "shift" | "manage" | "settings";

const TABS: {
  id: Tab;
  label: string;
  title: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
}[] = [
  { id: "sell", label: "Jual", title: "Jual", icon: IconSell },
  { id: "orders", label: "Pesanan", title: "Pesanan", icon: IconOrders },
  {
    id: "reservations",
    label: "Reservasi",
    title: "Reservasi",
    icon: IconCalendar,
  },
  { id: "shift", label: "Shift", title: "Shift", icon: IconShift },
  { id: "manage", label: "Kelola", title: "Kelola toko", icon: IconManage },
  {
    id: "settings",
    label: "Pengaturan",
    title: "Pengaturan",
    icon: IconSettings,
  },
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
    <div className="counter" data-ui-scope="" style={brandVars(brand)}>
      {phase === "boot" ? (
        <div className="c-boot">
          <ServingLoader
            scene="cloche"
            size="lg"
            label="Menyiapkan Servana Kasir…"
          />
        </div>
      ) : phase === "pair" ? (
        <PairScreen />
      ) : phase === "setup" ? (
        <SetupScreen />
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

function Frame({
  brandName,
  markUrl,
}: {
  brandName: string | null;
  markUrl: string | null;
}) {
  const {
    snapshot,
    online,
    live,
    alerts,
    reloadAll,
    refresh,
    reservations,
    unseenOrders,
    markOrdersSeen,
  } = useCounter();
  const [tab, setTab] = useState<Tab>("sell");
  const screenRef = useRef<HTMLElement | null>(null);
  const { pull, refreshing } = usePullToRefresh(screenRef, reloadAll, tab);
  // Refunds waiting to be handed back, counted on the Kelola tab. The tab in the path makes it read again when
  // the cashier comes back from another tab, so the count follows a refund just marked.
  const refunds = useResource<ManualRefundView[]>(
    snapshot?.cashier.permissions.includes("payment.config")
      ? `refunds/pending?tab=${tab}`
      : null,
  );
  // The socket drops for a moment on every reconnect; only a drop that lasts is worth a banner.
  const [liveLost, setLiveLost] = useState(false);
  const socketDown = online && live !== "live";
  useEffect(() => {
    const t = window.setTimeout(
      () => setLiveLost(socketDown),
      socketDown ? 5_000 : 0,
    );
    return () => window.clearTimeout(t);
  }, [socketDown]);
  useEffect(() => track("counter.screen_viewed", { screen: "sell" }), []);
  // Looking at the orders is what makes a new order seen; one arriving while they are open is seen at once.
  useEffect(() => {
    if (tab === "orders" && unseenOrders.length) markOrdersSeen();
  }, [tab, unseenOrders, markOrdersSeen]);
  const openTab = (next: Tab) => {
    if (next !== tab) track("counter.screen_viewed", { screen: next });
    setTab(next);
  };
  if (!snapshot) return null;

  // The reservations tab appears once the store takes them, or still has bookings to work through.
  const hasReservations = Boolean(
    reservations &&
    (reservations.enabled ||
      reservations.today.length ||
      reservations.upcoming.length),
  );
  // Without order.create the server refuses every order, so a sell tab would only offer refusals (#688).
  const canSell = snapshot.cashier.permissions.includes("order.create");
  // Kelola holds store open/close and channels (`store.write`), stock (`stock.manage`) and refunds to hand back (`payment.config`): shown to those who hold any.
  const canManage = snapshot.cashier.permissions.some(
    (p) =>
      p === "store.write" || p === "stock.manage" || p === "payment.config",
  );
  const tabs = TABS.filter(
    (t) =>
      (hasReservations || t.id !== "reservations") &&
      (canSell || t.id !== "sell") &&
      (canManage || t.id !== "manage"),
  );
  const waiting =
    reservations?.today.filter((r) => r.status === "booked").length ?? 0;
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
          <button
            key={t.id}
            type="button"
            className="c-rail-item"
            aria-current={t.id === current.id ? "page" : undefined}
            onClick={() => openTab(t.id)}
          >
            <t.icon />
            {t.label}
            {t.id === "orders" && unseenOrders.length ? (
              <span
                className="c-badge"
                aria-label={`${unseenOrders.length} pesanan baru`}
              >
                {unseenOrders.length}
              </span>
            ) : null}
            {t.id === "reservations" && waiting ? (
              <span
                className="c-badge c-badge-warn"
                aria-label={`${waiting} reservasi hari ini belum datang`}
              >
                {waiting}
              </span>
            ) : null}
            {t.id === "manage" && refunds.data?.length ? (
              <span
                className="c-badge c-badge-warn"
                aria-label={`${refunds.data.length} refund menunggu dikembalikan`}
              >
                {refunds.data.length}
              </span>
            ) : null}
            {t.id === "settings" && alerts.length ? (
              <span
                className={`c-badge${urgent.length ? "" : " c-badge-warn"}`}
                aria-label={`${alerts.length} masalah cetak`}
              >
                {alerts.length}
              </span>
            ) : null}
          </button>
        ))}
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
              title={
                online && live !== "live"
                  ? "Sambungan langsung terputus. Pesanan baru dicek setiap 30 detik."
                  : undefined
              }
            >
              <span className="c-live-dot" aria-hidden="true" />
              {!online
                ? "Offline"
                : live === "live"
                  ? "Online"
                  : "Live terputus"}
            </span>
          </div>
        </header>
        <ClosedTodayBanner closedToday={snapshot.closedToday} />
        <LateBanner />
        {liveLost && socketDown ? (
          <div className="c-conn-banner" role="status">
            <span className="c-live-dot" aria-hidden="true" />
            <p>
              <strong>Sambungan langsung terputus</strong>
              <small>
                Pesanan baru tetap dicek setiap 30 detik. Tarik layar ke bawah
                untuk memuat ulang sekarang.
              </small>
            </p>
          </div>
        ) : null}
        {top && current.id !== "settings" ? (
          <div
            className={`c-print-banner c-print-banner-${top.kind}`}
            role={top.kind === "warning" ? "status" : "alert"}
          >
            <IconAlert width={24} height={24} aria-hidden="true" />
            <p>
              <strong>
                {top.kind === "decision"
                  ? `Cek ${jobLabel(top.jobType).toLowerCase()}: sudah tercetak?`
                  : top.error.title}
              </strong>
              <small>
                {jobLabel(top.jobType)} · {top.stationName}
                {alerts.length > 1
                  ? ` · ${alerts.length - 1} masalah lain`
                  : ""}
              </small>
            </p>
            <button
              type="button"
              className="c-btn c-btn-ghost"
              onClick={() => openTab("settings")}
            >
              Lihat
            </button>
          </div>
        ) : null}
        {current.id === "sell" && unseenOrders.length ? (
          <div className="c-order-banner" role="status">
            <span className="c-live-dot" aria-hidden="true" />
            <p>
              <strong>
                {unseenOrders.length === 1
                  ? "1 pesanan baru masuk"
                  : `${unseenOrders.length} pesanan baru masuk`}
              </strong>
              <small>
                Dari tamu. Buka Pesanan untuk menerima bayar atau mulai buat.
              </small>
            </p>
            <button
              type="button"
              className="c-btn c-btn-primary"
              onClick={() => openTab("orders")}
            >
              Lihat pesanan
            </button>
          </div>
        ) : null}
        <ServiceRequests />
        <div
          className="c-pull"
          aria-hidden={!refreshing}
          style={{ height: refreshing ? 48 : pull }}
        >
          <IconRefresh
            width={22}
            height={22}
            className={refreshing ? "c-pull-spin" : undefined}
            style={
              refreshing
                ? undefined
                : {
                    transform: `rotate(${(pull / PULL_THRESHOLD) * 270}deg)`,
                    opacity: Math.min(1, pull / PULL_THRESHOLD),
                  }
            }
          />
          {refreshing ? (
            <span className="c-visually-hidden">Memuat ulang…</span>
          ) : null}
        </div>
        <main className="c-screen" key={current.id} ref={screenRef}>
          {current.id === "sell" ? (
            snapshot.shift ? (
              <PosScreen />
            ) : (
              <OpenShiftScreen />
            )
          ) : null}
          {current.id === "orders" ? <OrdersScreen /> : null}
          {current.id === "reservations" ? <ReservationsScreen /> : null}
          {current.id === "shift" ? <ShiftScreen /> : null}
          {current.id === "manage" ? <ManageScreen /> : null}
          {current.id === "settings" ? <SettingsScreen /> : null}
        </main>
      </div>
      {!online ? (
        <OfflineWall onRetry={() => refresh().catch(() => undefined)} />
      ) : null}
    </div>
  );
}

/** Blocks the till while the internet is down: nothing sent now would reach the kitchen. */
function OfflineWall({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div
      className="c-offline"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="offline-title"
      aria-describedby="offline-body"
    >
      <div className="c-offline-card">
        <IconWifiOff width={48} height={48} />
        <h2 id="offline-title">Internet mati</h2>
        <p id="offline-body">
          Pesanan tidak bisa dikirim dan pesanan tamu tidak masuk. Periksa Wi-Fi
          atau data seluler. Servana Kasir mencoba lagi setiap 5 detik.
        </p>
        <button
          type="button"
          className="c-btn c-btn-primary c-btn-xl"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onRetry().finally(() => setBusy(false));
          }}
        >
          Coba sambung lagi
        </button>
      </div>
    </div>
  );
}

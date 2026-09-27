import Image from "next/image";
import type { CSSProperties } from "react";
import { Check, Printer, QrCode, Sparkles, Star, TicketPercent, Wifi } from "lucide-react";
import { ServingArt } from "@/components/motion/ServingLoader";
import type { SiteLocale } from "@/lib/marketing/routes";

/**
 * Pictures of Servana's products for the public site. Servana Order is shown with real screenshots
 * of the guest app (demo menu, photos marked "Ilustrasi"); the other products are drawn in HTML so
 * they stay sharp and translate with the page. Each picture is one image to assistive technology,
 * named by `label`.
 */

const nth = (i: number) => ({ "--i": i }) as CSSProperties;

export const orderShots = {
  menu: { src: "/marketing/order-menu.webp", width: 780, height: 1540 },
  dish: { src: "/marketing/order-dish.webp", width: 780, height: 1520 },
  cart: { src: "/marketing/order-cart.webp", width: 780, height: 1500 },
  status: { src: "/marketing/order-status.webp", width: 780, height: 1500 },
} as const;

export type OrderShot = keyof typeof orderShots;

export function PhoneShot({ shot, label, priority = false, className }: { shot: OrderShot; label: string; priority?: boolean; className?: string }) {
  const image = orderShots[shot];
  return (
    <div className={["mock-phone", className].filter(Boolean).join(" ")}>
      <Image
        src={image.src}
        width={image.width}
        height={image.height}
        alt={label}
        priority={priority}
        sizes="(max-width: 640px) 70vw, 320px"
        className="mock-phone__screen"
      />
    </div>
  );
}

const counterText = {
  id: {
    title: "Pesanan",
    live: "Langsung",
    newOrder: "Baru",
    preparing: "Disiapkan",
    ready: "Siap",
    table: (n: number) => `Meja ${n}`,
    takeaway: "Bawa pulang",
    ticket: "Tiket dapur",
    printed: "Tercetak",
    note: "Catatan: tidak pedas",
  },
  en: {
    title: "Orders",
    live: "Live",
    newOrder: "New",
    preparing: "Preparing",
    ready: "Ready",
    table: (n: number) => `Table ${n}`,
    takeaway: "Takeaway",
    ticket: "Kitchen ticket",
    printed: "Printed",
    note: "Note: not spicy",
  },
} satisfies Record<SiteLocale, unknown>;

export function CounterMock({ locale, label }: { locale: SiteLocale; label: string }) {
  const t = counterText[locale];
  const orders = [
    { code: "A014", where: t.table(12), items: "Fettucini Alfredo with Chicken, Kopi Susu Gula Aren", state: "new" as const },
    { code: "A013", where: t.takeaway, items: "Chicken Sambal Matah", state: "preparing" as const },
    { code: "A012", where: t.table(4), items: "Hot Cafe Latte Reguler ×2", state: "ready" as const },
  ];
  const stateLabel = { new: t.newOrder, preparing: t.preparing, ready: t.ready };
  return (
    <div className="mock-tablet" role="img" aria-label={label}>
      <div className="mock-tablet__screen" aria-hidden="true">
        <div className="mock-counter__top">
          <strong>Servana Counter</strong>
          <span className="mock-live">
            <span className="mock-live__dot" />
            {t.live}
          </span>
          <Wifi />
        </div>
        <div className="mock-counter__body">
          <ol className="mock-counter__orders">
            {orders.map((order, i) => (
              <li key={order.code} className={`mock-order mock-order--${order.state}`} style={nth(i)}>
                <span className="mock-order__code">{order.code}</span>
                <span className="mock-order__where">{order.where}</span>
                <span className="mock-order__items">{order.items}</span>
                <span className="mock-order__state">{stateLabel[order.state]}</span>
              </li>
            ))}
          </ol>
          <div className="mock-counter__printer">
            <span className="mock-counter__printer-head">
              <Printer />
              {t.ticket}
            </span>
            <div className="mock-ticket">
              <b>A014 · {t.table(12)}</b>
              <span>1× Fettucini Alfredo with Chicken</span>
              <span>1× Kopi Susu Gula Aren</span>
              <em>{t.note}</em>
            </div>
            <span className="mock-counter__printed">
              <Check />
              {t.printed}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

const studioText = {
  id: {
    nav: ["Menu", "Toko", "Brand", "Staf", "CRM"],
    title: "Menu · Toko Tebet",
    category: "Pasta",
    available: "Tersedia",
    soldOut: "Habis",
    featured: "Rekomendasi",
    publish: "Terbitkan",
  },
  en: {
    nav: ["Menu", "Stores", "Brand", "Staff", "CRM"],
    title: "Menu · Tebet store",
    category: "Pasta",
    available: "Available",
    soldOut: "Sold out",
    featured: "Featured",
    publish: "Publish",
  },
} satisfies Record<SiteLocale, unknown>;

export function StudioMock({ locale, label }: { locale: SiteLocale; label: string }) {
  const t = studioText[locale];
  const dishes = [
    { name: "Fettucini Alfredo with Chicken", price: "Rp45.000", on: true, featured: true },
    { name: "Chicken Sambal Matah", price: "Rp30.000", on: true, featured: true },
    { name: "Fettucini Carbonara with Grilled Chicken", price: "Rp45.000", on: false, featured: false },
  ];
  return (
    <div className="mock-browser" role="img" aria-label={label}>
      <div className="mock-browser__bar" aria-hidden="true">
        <span />
        <span />
        <span />
        <em>/admin/menu</em>
      </div>
      <div className="mock-studio" aria-hidden="true">
        <aside className="mock-studio__nav">
          <strong>Servana Studio</strong>
          {t.nav.map((item, i) => (
            <span key={item} className={i === 0 ? "is-active" : undefined}>
              {item}
            </span>
          ))}
        </aside>
        <div className="mock-studio__main">
          <div className="mock-studio__head">
            <b>{t.title}</b>
            <span className="mock-studio__publish">{t.publish}</span>
          </div>
          <p className="mock-studio__cat">{t.category}</p>
          <ul className="mock-studio__list">
            {dishes.map((dish, i) => (
              <li key={dish.name} style={nth(i)}>
                <span className="mock-studio__thumb" />
                <span className="mock-studio__dish">
                  <b>{dish.name}</b>
                  <small>
                    {dish.price}
                    {dish.featured ? <em>{t.featured}</em> : null}
                  </small>
                </span>
                <span className={`mock-switch${dish.on ? " is-on" : ""}`}>
                  <span />
                </span>
                <small className="mock-studio__state">{dish.on ? t.available : t.soldOut}</small>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

const crmText = {
  id: {
    member: "Member Gold",
    points: "poin",
    earned: "+45 poin dari pesanan A014",
    voucher: "Voucher Rp15.000",
    voucherNote: "Untuk tamu yang tidak order selama 30 hari",
    recommend: "Mungkin suka",
    visits: "kunjungan",
  },
  en: {
    member: "Gold member",
    points: "points",
    earned: "+45 points from order A014",
    voucher: "Rp15.000 voucher",
    voucherNote: "For guests with no order in 30 days",
    recommend: "Might like",
    visits: "visits",
  },
} satisfies Record<SiteLocale, unknown>;

export function CrmMock({ locale, label }: { locale: SiteLocale; label: string }) {
  const t = crmText[locale];
  return (
    <div className="mock-crm" role="img" aria-label={label}>
      <div className="mock-crm__card" aria-hidden="true">
        <div className="mock-crm__who">
          <span className="mock-crm__avatar">R</span>
          <span>
            <b>Rina</b>
            <small>+62 812-••••-2231</small>
          </span>
          <span className="mock-crm__tier">
            <Star />
            {t.member}
          </span>
        </div>
        <div className="mock-crm__stats">
          <span>
            <b>1.240</b> {t.points}
          </span>
          <span>
            <b>9</b> {t.visits}
          </span>
        </div>
        <div className="mock-crm__earned">
          <Sparkles />
          {t.earned}
        </div>
        <div className="mock-crm__reco">
          <small>{t.recommend}</small>
          <span>Kopi Susu Gula Aren</span>
        </div>
      </div>
      <div className="mock-crm__voucher" aria-hidden="true">
        <TicketPercent />
        <span>
          <b>{t.voucher}</b>
          <small>{t.voucherNote}</small>
        </span>
      </div>
    </div>
  );
}

const kioskText = {
  id: { title: "Pesan di sini", sub: "Sentuh untuk mulai", member: "Punya QR member? Pindai di bawah", pay: "Bayar" },
  en: { title: "Order here", sub: "Touch to start", member: "Have a member QR? Scan below", pay: "Pay" },
} satisfies Record<SiteLocale, unknown>;

export function KioskMock({ locale, label }: { locale: SiteLocale; label: string }) {
  const t = kioskText[locale];
  return (
    <div className="mock-kiosk" role="img" aria-label={label}>
      <div className="mock-kiosk__screen" aria-hidden="true">
        <div className="mock-kiosk__hero">
          <div className="sl sl--cloche sl--md mock-kiosk__art">
            <ServingArt scene="cloche" />
          </div>
          <b>{t.title}</b>
          <small>{t.sub}</small>
        </div>
        <div className="mock-kiosk__grid">
          {["Pasta", "Rice", "Coffee", "Pastry"].map((name, i) => (
            <span key={name} style={nth(i)}>
              {name}
            </span>
          ))}
        </div>
        <div className="mock-kiosk__member">
          <QrCode />
          {t.member}
        </div>
      </div>
      <span className="mock-kiosk__stand" aria-hidden="true" />
    </div>
  );
}

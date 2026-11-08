"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { slug: "/periksa", label: "Periksa" },
  { slug: "", label: "WhatsApp" },
  { slug: "/web", label: "Web" },
  { slug: "/karakter", label: "Karakter" },
  { slug: "/tawaran", label: "Aturan tawaran" },
  { slug: "/hasil", label: "Hasil" },
  { slug: "/kuota", label: "Kuota" },
  { slug: "/uji-coba", label: "Uji coba" },
] as const;

/** The tabs of the Kak Servi menu; each is its own address, so WhatsApp keeps `/kak-servi`. */
export function KakServiTabs({ base }: { base: string }) {
  const pathname = usePathname().replace(/\/$/, "");
  return (
    <nav className="crm-tabs" aria-label="Bagian Kak Servi">
      {TABS.map((tab) => (
        <Link key={tab.slug} href={`${base}${tab.slug}`} aria-current={pathname === `${base}${tab.slug}` ? "page" : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

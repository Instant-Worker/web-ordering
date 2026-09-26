import type { Metadata, Viewport } from "next";
import "./counter.css";

export const metadata: Metadata = {
  title: "Servana Counter",
  description: "Kasir Servana untuk toko: jual, bayar, meja, dan cetak.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1f1b17",
};

export default function CounterLayout({ children }: { children: React.ReactNode }) {
  return <div lang="id">{children}</div>;
}

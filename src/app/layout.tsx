import type { Metadata } from "next";
import { Bricolage_Grotesque, Figtree, Fraunces, Playfair_Display } from "next/font/google";
import "./motion.css";
import "./serving-loader.css";
import "./globals.css";
import "./customization-v2.css";
import "./cart-v2.css";
import { DOCUMENT_LANG } from "@/lib/document-lang";

const figtree = Figtree({
  variable: "--font-ui",
  subsets: ["latin"],
  display: "swap",
});

// Display fonts a merchant can pick for its brand (ADR-023); browsers download only the one in use.
const playfair = Playfair_Display({
  variable: "--font-brand-classic",
  subsets: ["latin"],
  display: "swap",
});

const fraunces = Fraunces({
  variable: "--font-brand-warm",
  subsets: ["latin"],
  display: "swap",
});

const bricolage = Bricolage_Grotesque({
  variable: "--font-brand-bold",
  subsets: ["latin"],
  display: "swap",
});

// Pages that serve a merchant set their own title and description; this is only the fallback.
export const metadata: Metadata = {
  title: "Servana",
  description: "Servana: pemesanan lewat QR, menu digital, kasir dan CRM untuk restoran dan kafe.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang={DOCUMENT_LANG} className={`${figtree.variable} ${playfair.variable} ${fraunces.variable} ${bricolage.variable}`}>
      <body>{children}</body>
    </html>
  );
}

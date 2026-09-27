import type { Metadata } from "next";
import { Bricolage_Grotesque, Figtree, Fraunces, Playfair_Display } from "next/font/google";
import "./motion.css";
import "./serving-loader.css";
import "./globals.css";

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

export const metadata: Metadata = {
  title: "Nostro Cafe Ordering Preview",
  description: "A tenant-configurable restaurant ordering preview for Nostro Cafe.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${figtree.variable} ${playfair.variable} ${fraunces.variable} ${bricolage.variable}`}>
      <body>{children}</body>
    </html>
  );
}

import type { Metadata } from "next";
import { Figtree, Playfair_Display } from "next/font/google";
import "./motion.css";
import "./globals.css";

const figtree = Figtree({
  variable: "--font-ui",
  subsets: ["latin"],
  display: "swap",
});

const playfair = Playfair_Display({
  variable: "--font-display",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Nostro Cafe Ordering Preview",
  description: "A tenant-configurable restaurant ordering preview for Nostro Cafe.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${figtree.variable} ${playfair.variable}`}>
      <body>{children}</body>
    </html>
  );
}

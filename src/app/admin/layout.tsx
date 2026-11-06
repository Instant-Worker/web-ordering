import type { Metadata } from "next";
import "./admin.css";
import "./studio.css";

export const metadata: Metadata = {
  title: "Servana Studio",
  manifest: "/admin/manifest.webmanifest",
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // The admin UI is written in Indonesian; the root layout declares English for the guest app.
  return (
    <div className="admin" lang="id">
      {children}
    </div>
  );
}

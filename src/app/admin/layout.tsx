import type { Metadata } from "next";
import "./admin.css";

export const metadata: Metadata = {
  title: "Web Admin",
  robots: { index: false, follow: false },
};

export default function AdminRootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className="admin">{children}</div>;
}

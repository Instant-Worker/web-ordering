import { KakServiTabs } from "./KakServiTabs";
import "../crm/crm.css";
import "../ringkasan-harian/summary.css";
import "./order-wa.css";

export default async function KakServiLayout({ children, params }: { children: React.ReactNode; params: Promise<{ merchant: string }> }) {
  const { merchant } = await params;
  return (
    <div className="crm summary-page">
      <header className="crm-head crm-rise">
        <div>
          <h1>Kak Servi</h1>
          <p className="admin-muted">Asisten pemesanan untuk tamu. Semua mati sampai Anda menyalakannya di sini.</p>
        </div>
      </header>
      <KakServiTabs base={`/admin/m/${merchant}/kak-servi`} />
      {children}
    </div>
  );
}

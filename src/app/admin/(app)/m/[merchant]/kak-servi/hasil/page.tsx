import Link from "next/link";
import { formatIdr } from "@/lib/ordering/cart";
import { getDb } from "@/server/db/client";
import type { Arm } from "@/server/robot/arms";
import { getRobotSettings } from "@/server/robot/settings";
import { ARMS, PERIODS, loadResults, type ArmResult, type Period } from "@/server/robot/results";
import { MAX_CONVERSION_DROP_POINTS, MIN_ORDERS_PER_ARM, signedRupiah, type Lift, type Verdict } from "@/server/robot/results-stats";
import { requireWaOrderAccess } from "../access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kak Servi · Hasil · Servana Studio" };

const ARM_LABEL: Record<Arm, string> = { control: "Pembanding", core: "Inti", full: "Penuh" };
const WAY_LABEL: Record<string, string> = { complement: "Pelengkap setelah menu utama", together: "Sering dipesan bareng", context: "Konteks jam dan jenis pesanan" };
const DASH = "-";

const number = (n: number) => n.toLocaleString("id-ID");
/** A share as a percent with one decimal, or a dash when there is nothing to divide by. */
const share = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1).replace(".", ",")}%` : DASH);
const perSession = (arm: ArmResult) => (arm.sessions > 0 ? (arm.orders / arm.sessions).toFixed(2).replace(".", ",") : DASH);

function parsePeriod(raw: string | string[] | undefined): Period {
  return raw === "semua" ? "all" : (PERIODS.find((p) => String(p) === raw) ?? 7);
}

function LiftCard({ arm, control, lift, verdict }: { arm: ArmResult; control: ArmResult; lift: Lift | null; verdict: Verdict }) {
  const percent = (rupiah: number) => `${rupiah < 0 ? "-" : "+"}${Math.abs((rupiah / control.mean) * 100).toFixed(1).replace(".", ",")}%`;
  return (
    <article className="crm-card crm-kpi">
      <h3 className="crm-kpi-label">{ARM_LABEL[arm.arm]} terhadap pembanding</h3>
      {lift && control.mean > 0 ? (
        <>
          <span className="crm-kpi-value">{lift.diff < 0 ? signedRupiah(lift.diff) : `+${signedRupiah(lift.diff)}`} per pesanan</span>
          <span className="crm-kpi-note">
            Rentang 95%: {signedRupiah(lift.low)} sampai {signedRupiah(lift.high)} ({percent(lift.low)} sampai {percent(lift.high)} dari rata-rata pembanding).
          </span>
        </>
      ) : (
        <span className="crm-kpi-note">Selisih belum bisa dihitung: kedua kelompok perlu paling sedikit dua pesanan lunas.</span>
      )}
      <p className="hasil-verdict" role="status">
        {verdict.sentence}
      </p>
    </article>
  );
}

export default async function KakServiResultsPage({ params, searchParams }: { params: Promise<{ merchant: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ merchant: slug }, query] = await Promise.all([params, searchParams]);
  const { access, wholeMerchant } = await requireWaOrderAccess(slug);
  const days = parsePeriod(query.hari);
  const base = `/admin/m/${slug}/kak-servi`;

  if (!wholeMerchant) {
    return (
      <section className="crm-card crm-section crm-rise" aria-labelledby="robot-results">
        <h2 id="robot-results">Hasil</h2>
        <p className="admin-muted" role="note">
          Laporan ini menghitung semua cabang. Perlu akses ke semua cabang untuk membukanya.
        </p>
      </section>
    );
  }

  const db = getDb();
  const [results, settings] = await Promise.all([loadResults(db, access.merchantId, days), getRobotSettings(db, access.merchantId)]);
  const { arms } = results;
  const empty = ARMS.every((arm) => arms[arm].sessions === 0 && arms[arm].orders === 0) && results.ways.length === 0 && results.viaChat === 0;
  const unsplit = settings.arms.control + settings.arms.core === 0;

  return (
    <>
      <nav className="crm-tabs" aria-label="Periode laporan">
        {[...PERIODS, "all" as const].map((p) => (
          <Link key={p} href={`${base}/hasil?hari=${p === "all" ? "semua" : p}`} aria-current={p === days ? "page" : undefined}>
            {p === "all" ? "Sejak peluncuran" : `${p} hari terakhir`}
          </Link>
        ))}
      </nav>

      {empty ? (
        <section className="crm-card crm-section crm-rise" aria-labelledby="robot-results">
          <h2 id="robot-results">Hasil</h2>
          <p role="status">Belum ada data {days === "all" ? "sejak peluncuran" : `dalam ${days} hari terakhir`}.</p>
          <p className="admin-muted">
            {unsplit ? (
              <>
                Pembagian tamu sekarang «Tidak dibagi»: semua tamu mendapat tawaran penuh, jadi tidak ada pembanding untuk dibandingkan. Pilih pembagian di tab{" "}
                <Link href={`${base}/tawaran`}>Aturan tawaran</Link> untuk mulai mengukur.
              </>
            ) : (
              <>Tamu yang membuka menu setelah pembagian dinyalakan akan tercatat di sini. Tingkat tawaran harus menyala (tab Aturan tawaran) agar pembagian berlaku.</>
            )}
          </p>
        </section>
      ) : (
        <>
          <section className="crm-card crm-section crm-rise" aria-labelledby="robot-results">
            <h2 id="robot-results">Per kelompok</h2>
            <p className="admin-muted">
              Sejak {results.since?.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" })}. Tamu dihitung sekali: yang dibagi pada periode ini atau yang memesan di dalamnya. Pesanan uji tidak dihitung.
              Nilai per pesanan memakai pesanan lunas yang tidak dibatalkan.
            </p>
            <p role="status">
              Pesanan lewat chat Kak Servi: <strong>{number(results.viaChat)}</strong> pada periode ini (web dan WhatsApp, tanpa pesanan uji dan batal). Kasir melihatnya dengan tanda «Dari Kak Servi».
            </p>
            <div className="crm-table-scroll" role="region" aria-label="Hasil per kelompok, geser ke samping" tabIndex={0}>
              <table className="crm-table">
                <thead>
                  <tr>
                    <th scope="col">Kelompok</th>
                    <th scope="col" className="crm-num">Sesi</th>
                    <th scope="col" className="crm-num">Pesanan lunas</th>
                    <th scope="col" className="crm-num">Rata-rata per pesanan</th>
                  </tr>
                </thead>
                <tbody>
                  {ARMS.map((arm) => (
                    <tr key={arm}>
                      <th scope="row">{ARM_LABEL[arm]}</th>
                      <td className="crm-num">{number(arms[arm].sessions)}</td>
                      <td className="crm-num">{number(arms[arm].n)}</td>
                      <td className="crm-num">{arms[arm].n > 0 ? formatIdr(Math.round(arms[arm].mean)) : DASH}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="crm-section crm-rise" aria-labelledby="robot-lift">
            <h2 id="robot-lift">Kenaikan nilai per pesanan</h2>
            <div className="crm-grid crm-kpis">
              <LiftCard arm={arms.core} control={arms.control} lift={results.lifts.core} verdict={results.verdicts.core} />
              <LiftCard arm={arms.full} control={arms.control} lift={results.lifts.full} verdict={results.verdicts.full} />
            </div>
            <p className="admin-muted">
              Aturan keputusan (R3): lanjut bila batas bawah rentang 95% kenaikan di atas Rp0 dan pesanan per sesi tidak turun lebih dari {MAX_CONVERSION_DROP_POINTS} poin dari pembanding. Tidak ada
              kesimpulan sebelum tiap kelompok yang dibandingkan punya {MIN_ORDERS_PER_ARM} pesanan lunas. Rentang dihitung dengan selisih dua rata-rata cara Welch. Inti dan penuh diuji terhadap satu pembanding yang sama tanpa koreksi banyak-uji, jadi satu «Terbukti» adalah sinyal untuk terus memantau, bukan vonis.
            </p>
          </section>

          <section className="crm-card crm-section crm-rise" aria-labelledby="robot-ways">
            <h2 id="robot-ways">Tingkat diterima per cara tawaran</h2>
            {results.ways.length === 0 ? (
              <p className="admin-muted">Belum ada tawaran yang tampil pada periode ini.</p>
            ) : (
              <div className="crm-table-scroll" role="region" aria-label="Tawaran per cara, geser ke samping" tabIndex={0}>
                <table className="crm-table">
                  <thead>
                    <tr>
                      <th scope="col">Cara</th>
                      <th scope="col" className="crm-num">Tampil</th>
                      <th scope="col" className="crm-num">Diterima</th>
                      <th scope="col" className="crm-num">Tingkat diterima</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.ways.map((way) => (
                      <tr key={way.way}>
                        <th scope="row">{WAY_LABEL[way.way] ?? way.way}</th>
                        <td className="crm-num">{number(way.shown)}</td>
                        <td className="crm-num">{number(way.accepted)}</td>
                        <td className="crm-num">{share(way.accepted, way.shown)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="crm-card crm-section crm-rise" aria-labelledby="robot-guards">
            <h2 id="robot-guards">Metrik pengaman</h2>
            <p className="admin-muted">Pesanan per sesi menghitung semua pesanan yang masuk, lunas atau belum. Batal termasuk pesanan yang dikembalikan dananya.</p>
            <div className="crm-table-scroll" role="region" aria-label="Metrik pengaman per kelompok, geser ke samping" tabIndex={0}>
              <table className="crm-table">
                <thead>
                  <tr>
                    <th scope="col">Kelompok</th>
                    <th scope="col" className="crm-num">Tawaran ditandai «tidak pas»</th>
                    <th scope="col" className="crm-num">Tawaran ditolak («tidak»)</th>
                    <th scope="col" className="crm-num">Pesanan batal</th>
                    <th scope="col" className="crm-num">Pesanan per sesi</th>
                  </tr>
                </thead>
                <tbody>
                  {ARMS.map((arm) => (
                    <tr key={arm}>
                      <th scope="row">{ARM_LABEL[arm]}</th>
                      <td className="crm-num">{arm === "control" ? DASH : share(results.shownByArm[arm].notFit, results.shownByArm[arm].shown)}</td>
                      <td className="crm-num">{arm === "control" ? DASH : share(results.shownByArm[arm].declined, results.shownByArm[arm].shown)}</td>
                      <td className="crm-num">{share(arms[arm].cancelled, arms[arm].orders)}</td>
                      <td className="crm-num">{perSession(arms[arm])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="admin-muted">Pembanding tidak melihat tawaran, jadi tingkat «tidak pas» dan tawaran ditolak tidak ada untuknya.</p>
          </section>
        </>
      )}
    </>
  );
}

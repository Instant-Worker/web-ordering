import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/db/types";
import { getReadiness } from "@/server/order/wa/readiness";
import { listStoreQuotas } from "./quota";
import { getWebQuotaStatus } from "./web-quota";
import { getQuotaStatus } from "@/server/order/wa/quota-status";
import { listStoreWeb } from "./settings";

/**
 * The «Periksa» tab of Kak Servi (ROB-12, issue #1109): what must be in place before guests meet Kak Servi, each row ready
 * or saying what is missing, with the Studio page that fixes it. It only reads, counts from the merchant's own data on
 * every load and stores nothing, so it cannot go stale. Every query is scoped by `merchant_id`.
 */

type CheckKey = "stores" | "web" | "callStaff" | "number" | "quota";

export interface CheckItem {
  key: CheckKey;
  label: string;
  done: boolean;
  /** A row that does not block «all ready»: WhatsApp is for merchants who take orders there. */
  optional: boolean;
  /** One or two sentences: what is there, or what is missing and the next step. */
  detail: string;
  /** Where in Studio to fix it. */
  href: string;
  /** The link text, naming the page. */
  linkText: string;
}

const list = (names: string[]) => (names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} dan ${names.length - 3} lainnya`);

export async function getKakServiChecks(db: Kysely<DB>, merchantId: string, slug: string, now = new Date()): Promise<CheckItem[]> {
  const base = `/admin/m/${slug}`;
  const [readiness, stores, webPool, waPool, webCaps] = await Promise.all([
    getReadiness(db, merchantId, slug, process.env, now),
    listStoreWeb(db, merchantId),
    getWebQuotaStatus(db, merchantId, now),
    getQuotaStatus(db, merchantId, now),
    listStoreQuotas(db, merchantId, "web", now),
  ]);
  const ready = (key: "number" | "stores") => readiness.find((r) => r.key === key)?.done === true;
  const on = stores.filter((s) => s.webEnabled);
  // «Panggil staf» shows only when the branch has the switch on and the table service (a QR meja dine-in channel with «Panggil pelayan»).
  const noCall = on.filter((s) => s.callStaffEnabled && s.tableCall !== "ready");
  const capped = webCaps.filter((c) => c.cap !== null && c.used >= c.cap && on.some((s) => s.storeId === c.storeId)).map((c) => c.storeName);
  const full = [webPool.state === "out" && "web", waPool.state === "out" && "WhatsApp"].filter((x): x is string => !!x);
  const near = [webPool.state === "near" && "web", waPool.state === "near" && "WhatsApp"].filter((x): x is string => !!x);

  return [
    {
      key: "stores",
      label: "Info cabang",
      done: ready("stores"),
      optional: false,
      detail: ready("stores")
        ? "Ada cabang aktif dengan kode dan cara pesan yang menyala."
        : "Belum ada cabang aktif dengan kode dan cara pesan (makan di tempat atau bawa pulang) yang menyala. Isi di Cabang.",
      href: `${base}/stores`,
      linkText: "Buka Cabang",
    },
    {
      key: "web",
      label: "Kak Servi di halaman pesan",
      done: on.length > 0,
      optional: false,
      detail:
        stores.length === 0
          ? "Belum ada cabang aktif. Tambah cabang dulu di Cabang."
          : on.length > 0
            ? `Menyala di ${on.length} dari ${stores.length} cabang: ${list(on.map((s) => s.storeName))}.`
            : "Belum menyala di cabang mana pun, jadi tamu belum melihat tombol Kak Servi. Nyalakan di tab Web.",
      href: `${base}/kak-servi/web`,
      linkText: "Buka tab Web",
    },
    {
      key: "callStaff",
      label: "Tombol «Panggil staf»",
      done: on.length > 0 && noCall.length === 0,
      optional: false,
      detail:
        on.length === 0
          ? "Dicek setelah Kak Servi menyala di satu cabang."
          : noCall.length === 0
            ? "Tombol tampil di meja bernomor, atau sudah Anda matikan, di semua cabang yang menyala."
            : `Saklar menyala, tetapi tombol belum tampil di meja ${list(noCall.map((s) => s.storeName))}. Di Cabang > Cara pesan, pilih «QR di meja» untuk Makan di tempat dan nyalakan «Panggil pelayan».`,
      href: noCall.length > 0 ? `${base}/stores/${noCall[0].storeId}#channel` : `${base}/kak-servi/web`,
      linkText: noCall.length > 0 ? `Buka Cabang ${noCall[0].storeName}` : "Buka tab Web",
    },
    {
      key: "number",
      label: "Nomor WhatsApp",
      done: ready("number"),
      optional: true,
      detail: ready("number")
        ? "Nomor tersambung dan order lewat WhatsApp menyala."
        : "Belum siap: nomor belum tersambung, awalan kode toko belum diisi, atau saklar order WhatsApp belum menyala. Lewati bila Anda tidak menerima pesanan lewat WhatsApp.",
      href: `${base}/kak-servi#wa-settings`,
      linkText: "Buka tab WhatsApp",
    },
    {
      key: "quota",
      label: "Kuota",
      done: full.length === 0 && capped.length === 0,
      optional: false,
      detail:
        full.length > 0
          ? `Kuota ${full.join(" dan ")} bulan ini habis, jadi Kak Servi berhenti memakai model. Minta tambah kuota di tab Kuota.`
          : capped.length > 0
            ? `Batas bulan ini di ${list(capped)} sudah penuh atau diset 0; cabang itu berhenti memakai model. Ubah batasnya di tab Kuota.`
            : near.length > 0
              ? `Kuota ${near.join(" dan ")} sudah terpakai 80 persen atau lebih. Pantau di tab Kuota.`
              : "Kuota bulan ini masih cukup.",
      href: `${base}/kak-servi/kuota`,
      linkText: "Buka tab Kuota",
    },
  ];
}

import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { MenuBookChoices, MenuBookView } from "@/server/order/wa/menu-book-store";
import type { MenuBookStyle } from "@/server/order/wa/menu-book";
import { buildMenuBookAction, saveMenuBookStyleAction } from "./robot-actions";

const KIND_LABEL = { cover: "Sampul", menu: "Menu", custom: "Pilihan", last: "Penutup" } as const;

const STYLES: { value: MenuBookStyle; name: string; hint: string }[] = [
  { value: "a", name: "Daftar bertitik", hint: "Tanpa foto. Paling ringan dan cepat dibaca. Bawaan." },
  { value: "b", name: "Kartu foto besar", hint: "Dua kolom, foto di atas tiap menu." },
  { value: "c", name: "Baris foto bulat", hint: "Foto kecil bulat di kiri, daftar rapat." },
  { value: "d", name: "Unggulan + daftar", hint: "Satu menu unggulan berfoto lebar, lalu daftar." },
];

const when = (date: Date | null) => (date ? new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(date) : null);

function stateLine(book: MenuBookView): string {
  if (book.status === "failed") return `Gagal: ${book.error ?? "alasan tidak diketahui"}.${book.pages.length > 0 ? " Tamu masih menerima buku yang lama." : ""}`;
  if (book.status === "none") return "Belum ada buku menu. Dibuat otomatis setiap hari pukul 06.00, atau buat sekarang.";
  const made = `Dibuat ${when(book.renderedAt)}, ${book.pages.length} halaman.`;
  return book.unchanged ? `${made} Dicek ${when(book.checkedAt)}: tidak ada perubahan, buku ini tetap dipakai.` : made;
}

/** The menu book guests get when they do not know what to order (ROB-14): one block per branch, with a button to make it now. */
export function MenuBookCard({ slug, books, choices, canEdit }: { slug: string; books: MenuBookView[]; choices: MenuBookChoices; canEdit: boolean }) {
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="wa-book">
      <h2 id="wa-book">Buku menu</h2>
      <p className="admin-muted">
        Gambar semua menu dengan harga dan pilihannya. Kak Servi mengirimnya di awal chat bila tamu belum tahu mau pesan apa. Dibuat setiap hari pukul 06.00, hanya bila menu, harga,
        atau info cabang berubah.
      </p>
      {books.length === 0 && <p className="admin-muted">Belum ada cabang yang bisa dipesan tamu.</p>}
      {books.map((book) => (
        <div key={book.storeId} className="order-wa-store" data-status={book.status}>
          <h3>{book.storeName}</h3>
          <p className={book.status === "failed" ? "admin-error" : "admin-muted"} role={book.status === "failed" ? "alert" : undefined}>
            {stateLine(book)}
          </p>
          {book.pages.length > 0 && (
            <ol className="menu-book-pages" aria-label={`Halaman buku menu ${book.storeName}`}>
              {book.pages.map((page, index) => (
                <li key={page.key}>
                  <a href={page.url} target="_blank" rel="noreferrer" aria-label={`Buka halaman ${index + 1}, ${KIND_LABEL[page.kind]}, ${book.storeName}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- a stored picture served as it is */}
                    <img src={page.url} alt="" width={90} height={160} loading="lazy" />
                    <span>{KIND_LABEL[page.kind]}</span>
                  </a>
                </li>
              ))}
            </ol>
          )}
          {canEdit && (
            <ActionForm action={saveMenuBookStyleAction.bind(null, slug, book.storeId)} aria-label={`Gaya buku menu ${book.storeName}`}>
              <fieldset className="menu-book-styles">
                <legend>Gaya buku menu</legend>
                <p className="admin-muted">Berlaku untuk cabang ini dan dipakai pada buku berikutnya. Menu tanpa foto memakai gambar bawaan sistem, tidak ada foto karangan.</p>
                {STYLES.map((style) => (
                  <label key={style.value} className="menu-book-style">
                    <input type="radio" name="style" value={style.value} defaultChecked={book.style === style.value} />
                    <span>
                      <strong>{style.name}</strong>
                      <span className="admin-muted">{style.hint}</span>
                    </span>
                  </label>
                ))}
                {choices.photoCount < choices.dishCount && (
                  <p className="admin-muted" role="note">
                    Baru {choices.photoCount} dari {choices.dishCount} menu punya foto. Menu tanpa foto memakai gambar bawaan.
                  </p>
                )}
                <label>
                  Menu unggulan (untuk gaya Unggulan + daftar)
                  <select name="featuredDishId" defaultValue={book.featuredDishId ?? ""} disabled={choices.featured.length === 0}>
                    <option value="">{choices.featured.length === 0 ? "Belum ada menu berfoto" : "Tanpa menu unggulan"}</option>
                    {choices.featured.map((dish) => (
                      <option key={dish.id} value={dish.id}>
                        {dish.name}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
              <SubmitButton>Simpan gaya</SubmitButton>
            </ActionForm>
          )}
          {canEdit && (
            <ActionForm action={buildMenuBookAction.bind(null, slug, book.storeId)} aria-label={`Buat buku menu ${book.storeName} sekarang`}>
              <SubmitButton>{book.pages.length > 0 ? "Buat ulang sekarang" : "Buat buku menu sekarang"}</SubmitButton>
            </ActionForm>
          )}
        </div>
      ))}
    </section>
  );
}

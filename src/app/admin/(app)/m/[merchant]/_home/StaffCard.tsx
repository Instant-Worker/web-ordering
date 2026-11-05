import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { formatPhone } from "@/server/crm/contact";
import { getDb } from "@/server/db/client";
import { WAITING_LIMIT, listWaitingGuests } from "@/server/order/wa/staff-queue";
import { storeReach } from "@/server/stores/reach";
import type { MerchantAccess } from "@/server/auth/service";
import { handBackWaGuestAction } from "./staff-actions";

const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });
const REASON = { guest: "Minta staf", allergy: "Tanya alergi", ai_off: "Balasan otomatis mati", unclear: "Pesan tidak terbaca" } as const;

/** `10.43` as the design writes it. */
const at = (d: Date) => clock.format(d).replace(":", ".");

/**
 * "Tamu minta staf" on Hari ini (ADR-090, part d3; design «Studio HP: tamu minta staf»). Nothing when nobody waits.
 * Not an inbox: no history, only the number, the last words and the two buttons.
 */
export async function StaffCard({ slug, access }: { slug: string; access: MerchantAccess }) {
  const reach = await storeReach(access.merchantId, access.membershipId);
  const guests = await listWaitingGuests(getDb(), access.merchantId, reach);
  if (guests.length === 0) return null;
  return (
    <section className="crm-card crm-section crm-rise" aria-labelledby="wa-staff-title">
      <h2 id="wa-staff-title">Tamu minta staf</h2>
      <p className="admin-muted">{guests.length >= WAITING_LIMIT ? `${WAITING_LIMIT}+` : guests.length} perlu staf</p>
      <ul className="wa-waiting">
        {guests.map((g) => (
          <li key={g.id}>
            <p>
              <strong>{formatPhone(g.peer)}</strong> <span className="crm-status" data-tone="accent">{REASON[g.reason]}</span>
            </p>
            <p className="admin-muted">
              {at(g.since)} · {g.storeName}
            </p>
            {g.snippet && <p>Pesan terakhir: &ldquo;{g.snippet}&rdquo;</p>}
            <div className="wa-waiting-actions">
              <a className="admin-button" href={`https://wa.me/${g.peer.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" aria-label={`Hubungi ${formatPhone(g.peer)} di WhatsApp`}>
                Hubungi tamu di WhatsApp
              </a>
              <ActionForm action={handBackWaGuestAction.bind(null, slug, g.id)} aria-label={`Kembalikan ${formatPhone(g.peer)} ke agen`} announceSaved={false}>
                <SubmitButton variant="quiet">Kembalikan ke agen</SubmitButton>
              </ActionForm>
            </div>
            <p className="admin-muted">Agen diam sampai Anda menekan Kembalikan ke agen, atau sampai {at(g.holdsUntil)}. Tidak ada riwayat percakapan di sini.</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

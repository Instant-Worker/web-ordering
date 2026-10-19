import { ShoppingBag, UtensilsCrossed } from "lucide-react";
import { ActionField, ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import type { ActionState } from "@/components/admin/action-state";
import { PayPerOrderFallbackNote } from "@/components/admin/PaymentFallbackBanner";
import { CHANNEL_NAMES, PAYMENT_TIMING_NAMES } from "@/app/admin/(app)/m/[merchant]/stores/labels";
import { formatIdr } from "@/lib/ordering/cart";
import { PREORDER_KITCHEN_MAX, PREORDER_LEAD_MAX, PREORDER_MAX_DAYS, PREORDER_SLOT_MINUTES } from "@/server/order/preorder";
import type { ChannelConfig } from "@/server/stores/config";

/*
 * One channel's card on the store page's "Cara pesan" tab: its switch, "Hanya di kasir", pay mode, table
 * service, minimum order, order form and pre-order. Moved out of the page so a test can render it and check
 * what it passes on, such as the sandbox reason to the note under "Bayar tiap pesan" (review 5566982248 of #349).
 */

export type TemplateOption = { id: string; name: string };

/** Picks the order form guests fill in (ADR-038); empty means none. */
function FormSelect({ templates, value, canWrite, label }: { templates: TemplateOption[]; value: string | null; canWrite: boolean; label: string }) {
  return (
    <label className="studio-channel-form">
      {label}
      <select name="formTemplateId" defaultValue={value ?? ""} disabled={!canWrite}>
        <option value="">Tanpa form</option>
        {templates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Scheduled pickup on the takeaway card (ADR-043). A checkbox, not a switch: the card's switch dims the whole card. */
function PreorderFields({ preorder, canWrite }: { preorder: NonNullable<ChannelConfig["preorder"]>; canWrite: boolean }) {
  return (
    <fieldset className="studio-preorder">
      <legend>Pesan untuk nanti</legend>
      <label className="admin-check">
        <input type="checkbox" name="preorderEnabled" defaultChecked={preorder.enabled} disabled={!canWrite} aria-describedby="preorder-help" />
        <span>Tamu bisa memilih jam ambil</span>
      </label>
      <small id="preorder-help" className="admin-muted">
        Slot mengikuti jam buka dan tanggal tutup cabang. Tiket dapur dan POS dikirim menjelang jam ambil.
      </small>
      <div className="studio-preorder-grid">
        <ActionField
          name="preorderMaxDays"
          label="Maksimal hari ke depan"
          hint={`0 sampai ${PREORDER_MAX_DAYS} hari; 0 = hari ini saja`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_MAX_DAYS}
          defaultValue={preorder.maxDaysAhead}
          disabled={!canWrite}
        />
        <ActionField
          name="preorderLead"
          label="Waktu siap minimal (menit)"
          hint={`0 sampai ${PREORDER_LEAD_MAX} menit`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_LEAD_MAX}
          defaultValue={preorder.leadMinutes}
          disabled={!canWrite}
        />
        <ActionField
          name="preorderKitchen"
          label="Kirim ke dapur (menit sebelum ambil)"
          hint={`0 sampai ${PREORDER_KITCHEN_MAX} menit`}
          type="number"
          inputMode="numeric"
          min={0}
          max={PREORDER_KITCHEN_MAX}
          defaultValue={preorder.kitchenMinutes}
          disabled={!canWrite}
        />
      </div>
      <div className="studio-preorder-slot" role="radiogroup" aria-label="Jarak slot">
        <span aria-hidden="true">Jarak slot</span>
        <div className="studio-segments">
          {PREORDER_SLOT_MINUTES.map((minutes) => (
            <label key={minutes}>
              <input type="radio" name="preorderSlot" value={minutes} defaultChecked={preorder.slotMinutes === minutes} disabled={!canWrite} />
              <span>{minutes} menit</span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

export function ChannelCard({
  action,
  slug,
  storeId,
  config,
  canWrite,
  templates,
  gatewayOn,
  fallbackReason,
}: {
  /** The store page's `saveChannelAction` bound to the merchant; a prop so the card renders in a test. */
  action: (state: ActionState, formData: FormData) => Promise<ActionState>;
  slug: string;
  storeId: string;
  config: ChannelConfig;
  canWrite: boolean;
  templates: TemplateOption[];
  /** Whether online payment can be taken now; without it "Bayar tiap pesan" is paid at the counter (ADR-034). */
  gatewayOn: boolean;
  /** Why not, for the note: no gateway, or only sandbox keys (#336). */
  fallbackReason: "none" | "sandbox";
}) {
  const Icon = config.channel === "dine_in" ? UtensilsCrossed : ShoppingBag;
  const timings = config.channel === "dine_in" ? ["pay_per_order", "pay_at_counter", "open_bill"] : ["pay_per_order", "pay_at_counter"];
  return (
    <ActionForm action={action} className="admin-form studio-channel" aria-label={CHANNEL_NAMES[config.channel]}>
      <input type="hidden" name="storeId" value={storeId} />
      <input type="hidden" name="channel" value={config.channel} />
      <div className="studio-channel-head">
        <span className="studio-icon-tile" aria-hidden="true">
          <Icon size={20} />
        </span>
        <strong>{CHANNEL_NAMES[config.channel]}</strong>
        <label className="studio-switch">
          <input type="checkbox" name="isEnabled" defaultChecked={config.isEnabled} disabled={!canWrite} />
          <span className="studio-switch-track" aria-hidden="true" />
          <span className="admin-visually-hidden">Aktifkan {CHANNEL_NAMES[config.channel]}</span>
        </label>
      </div>
      <div className="studio-channel-body">
        {/* The store runs the channel for Counter, but guests cannot order it themselves (PM decision on #355). */}
        <label className="studio-switch studio-switch-row">
          <input type="checkbox" name="guestOff" defaultChecked={config.guestOrdering === false} disabled={!canWrite} />
          <span className="studio-switch-track" aria-hidden="true" />
          <span>
            Hanya di kasir
            <span className="studio-switch-help">Tamu tidak bisa memesan {CHANNEL_NAMES[config.channel].toLowerCase()} sendiri. Kasir tetap bisa mencatatnya di Servana Counter.</span>
          </span>
        </label>
        {config.channel === "dine_in" && (
          <fieldset>
            <legend>Tamu memesan lewat</legend>
            <div className="studio-segments">
              <label>
                <input type="radio" name="dineInMode" value="table_qr" defaultChecked={config.dineInMode === "table_qr"} disabled={!canWrite} />
                <span>QR di meja</span>
              </label>
              <label>
                <input type="radio" name="dineInMode" value="counter" defaultChecked={config.dineInMode === "counter"} disabled={!canWrite} />
                <span>QR di kasir</span>
              </label>
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend>Cara bayar</legend>
          <div className="studio-choice-list">
            {timings.map((timing) => {
              // Without a gateway "Bayar tiap pesan" can still be chosen; guests pay at the counter until it is on (ADR-034).
              const noteId = timing === "pay_per_order" && !gatewayOn ? `bayar-tiap-pesan-${config.channel}` : undefined;
              return (
                <div key={timing} className="studio-choice-item">
                  <label className="studio-choice">
                    <input
                      type="radio"
                      name="paymentTiming"
                      value={timing}
                      defaultChecked={config.paymentTiming === timing}
                      disabled={!canWrite}
                      aria-describedby={noteId}
                    />
                    <span>
                      <strong>{PAYMENT_TIMING_NAMES[timing].label}</strong>
                      <small>{PAYMENT_TIMING_NAMES[timing].help}</small>
                    </span>
                  </label>
                  {noteId ? <PayPerOrderFallbackNote slug={slug} id={noteId} reason={fallbackReason} /> : null}
                </div>
              );
            })}
          </div>
        </fieldset>
        {config.channel === "dine_in" && (
          <fieldset>
            <legend>Dari QR di meja, tamu bisa</legend>
            <div className="studio-choice-list">
              <label className="studio-switch studio-switch-row">
                <input type="checkbox" name="callWaiter" defaultChecked={config.callWaiter} disabled={!canWrite} />
                <span className="studio-switch-track" aria-hidden="true" />
                <span>
                  Panggil pelayan
                  <span className="studio-switch-help">Panggilan muncul dan berbunyi di Servana Counter.</span>
                </span>
              </label>
              <label className="studio-switch studio-switch-row">
                <input type="checkbox" name="requestBill" defaultChecked={config.requestBill} disabled={!canWrite} />
                <span className="studio-switch-track" aria-hidden="true" />
                <span>
                  Minta bill
                  <span className="studio-switch-help">Staf membawa bill ke meja. Dengan open bill, tamu juga bisa melihat tagihan mejanya.</span>
                </span>
              </label>
            </div>
          </fieldset>
        )}
        <label>
          Minimal pesanan (Rp)
          <input
            name="minOrderAmount"
            inputMode="numeric"
            pattern="[0-9.]*"
            defaultValue={config.minOrderAmount ? String(config.minOrderAmount) : ""}
            placeholder="Tanpa minimal"
            disabled={!canWrite}
          />
          {config.minOrderAmount > 0 && <small className="admin-muted">Sekarang {formatIdr(config.minOrderAmount)}</small>}
        </label>
        <FormSelect templates={templates} value={config.formTemplateId} canWrite={canWrite} label="Form yang diisi tamu" />
        {config.preorder && <PreorderFields preorder={config.preorder} canWrite={canWrite} />}
      </div>
      {canWrite && (
        <div className="studio-form-actions">
          <SubmitButton>Simpan {CHANNEL_NAMES[config.channel].toLowerCase()}</SubmitButton>
        </div>
      )}
    </ActionForm>
  );
}


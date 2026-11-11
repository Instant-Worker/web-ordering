import { ActionForm, SubmitButton } from "@/components/admin/ActionForm";
import { eraseCustomerAction } from "../actions";

/** "Hapus data pribadi" on a customer's page (UU PDP); `open` when the owner came from a Hapus link. */
export function ErasePanel({ slug, customerId, unit, open }: { slug: string; customerId: string; unit: string; open: boolean }) {
  return (
    <details className="crm-details" open={open}>
      <summary>Hapus data pribadi</summary>
      <div className="crm-details-body" id="hapus-data">
        <p className="admin-muted">
          Untuk permintaan pelanggan sesuai UU PDP. Nama, nomor HP, email, dan tanggal lahir dihapus, {unit} hangus, voucher dibatalkan. Angka penjualan tetap tercatat; di pesanan, nomor HP hanya tersisa empat digit terakhir. Tidak bisa dibatalkan.
        </p>
        <ActionForm action={eraseCustomerAction.bind(null, slug, customerId)} className="admin-form">
          <label>
            <span>Ketik HAPUS untuk mengonfirmasi</span>
            <input name="confirm" autoComplete="off" required />
          </label>
          <SubmitButton variant="danger">Hapus data pelanggan</SubmitButton>
        </ActionForm>
      </div>
    </details>
  );
}

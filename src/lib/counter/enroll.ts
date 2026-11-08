/*
 * Pairing a device inside the app (KSR-11, ADR-110): the shapes of the two calls in docs/COUNTER_API.md,
 * and the words the screens show for what can go wrong. The pairing token lives in memory only.
 */

export interface EnrollStore {
  id: string;
  code: string;
  name: string;
  merchantName: string;
}

export interface EnrollStart {
  enrollToken: string;
  expiresAt: string;
  account: { name: string };
  stores: EnrollStore[];
}

export interface EnrollResult {
  deviceToken: string;
  device: { id: string; code: string; name: string };
  store: { id: string; code: string; name: string };
  /** Present when the account may use Counter at the store: it is signed in on the new device. */
  session: { sessionToken: string; expiresAt: string } | null;
}

/** What the pairing sign-in says when it fails; wrong credentials read the same whatever the server worded. */
export function enrollErrorMessage(error: { code: string; message: string; details?: Record<string, unknown> } | null): string {
  if (!error) return "Terjadi kesalahan. Coba lagi.";
  if (error.code === "unauthorized" && error.details?.reason === "invalid") return "Email atau kata sandi salah.";
  if (error.code === "forbidden" && error.details?.reason === "manager_required") {
    return "Perangkat ini belum dipasang. Akun ini tidak boleh memasangnya: minta manajer atau pemilik toko masuk di sini dengan akunnya.";
  }
  return error.message;
}

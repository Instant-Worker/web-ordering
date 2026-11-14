/**
 * "Ingat nama dan nomor saya" (P4): the guest's own opt-in to keep name and phone on this device only.
 * Nothing is read or written unless the guest ticked it; every storage call is guarded because storage can be
 * blocked or full. Nothing here is sent anywhere.
 */
export type RememberedContact = { name: string; phone: string };

const key = (tenantId: string) => `servana.guest-contact.${tenantId}`;

export function loadRememberedContact(tenantId: string): RememberedContact | null {
  try {
    const raw = window.localStorage.getItem(key(tenantId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<RememberedContact> | null;
    if (!value || typeof value !== "object") return null;
    return { name: typeof value.name === "string" ? value.name : "", phone: typeof value.phone === "string" ? value.phone : "" };
  } catch {
    return null;
  }
}

export function saveRememberedContact(tenantId: string, contact: RememberedContact): void {
  try {
    window.localStorage.setItem(key(tenantId), JSON.stringify(contact));
  } catch {
    // Storage blocked or full: the order goes on without remembering.
  }
}

export function clearRememberedContact(tenantId: string): void {
  try {
    window.localStorage.removeItem(key(tenantId));
  } catch {
    // Nothing to clear if storage is not reachable.
  }
}

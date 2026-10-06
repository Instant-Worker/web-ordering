import { hasPermission } from "@/server/auth/policy";

/**
 * Who may see full phone numbers and emails in CRM reports and their CSV exports. Reports mask
 * contact by default, since an export carries every matching member at once. There is no permission
 * for this alone yet (adding one needs a migration), so it rides on `crm.write`: staff who may edit
 * customer profiles already see and change their contact details.
 */
export const FULL_CONTACT_PERMISSION = "crm.write";

export function canSeeFullContact(access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> }): boolean {
  return hasPermission(access, FULL_CONTACT_PERMISSION);
}

/** Full contact only when the staff member asked for it and may see it. */
export function fullContactAllowed(access: { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> }, requested: boolean): boolean {
  return requested && canSeeFullContact(access);
}

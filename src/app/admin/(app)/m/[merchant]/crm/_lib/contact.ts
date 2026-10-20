import { hasPermission } from "@/server/auth/policy";
import type { ContactView } from "@/server/crm/contact";

type Access = { isPlatformAdmin?: boolean; permissions: ReadonlySet<string> };

/**
 * Who sees customers' phone numbers and emails in full (PM CRM on #550, UU PDP). Staff who may only
 * read CRM, such as the default Manajer toko, see them masked ("0812****5678"); staff who may change
 * customers or message them see them in full, since both already work with the contact.
 */
export function canSeeFullContact(access: Access): boolean {
  return hasPermission(access, "crm.write") || hasPermission(access, "crm.campaign");
}

/** What the customer queries return for this staff member: masking happens in the query (#550). */
export function contactView(access: Access): ContactView {
  return canSeeFullContact(access) ? "full" : "masked";
}

/** Full contact only when the staff member asked for it and may see it. */
export function fullContactAllowed(access: Access, requested: boolean): boolean {
  return requested && canSeeFullContact(access);
}

/**
 * The customer export is the owner's alone (#550): one file carries every customer at once. Platform
 * admins keep it for support, as they keep every page. The owner's file is in full (#551).
 */
export function mayExportCustomers(who: { viaPlatform: boolean; owner: boolean }): boolean {
  return who.viaPlatform || who.owner;
}

/**
 * Names of groups a promo makes for itself. A one-off group is named "<label> · <16 hex>" so that two
 * promos to the same group never share a row (`oneOffName`, quick-promo.ts); the code is for the
 * database, not for staff. Screens show `plainGroupName` (#622, QA S4 of 28 Oct: "a3ac968647e260d3").
 */
const ONE_OFF_SUFFIX = / · [0-9a-f]{16}$/;

/** The group's name as staff know it, without the code a one-off group carries. */
export function plainGroupName(name: string): string {
  return name.replace(ONE_OFF_SUFFIX, "");
}

/** Why Beri voucher is closed to this person, and whom to ask: a Manajer cannot ask a manager (#622). */
export function voucherDeniedNote(roleName: string | null): string {
  const asks = /^manajer/i.test(roleName ?? "") ? "owner" : "owner atau manajer";
  return `Memberi voucher butuh izin voucher. Minta ${asks}.`;
}

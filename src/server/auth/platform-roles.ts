/*
 * Fixed platform roles (ADR-114). A platform admin has one role; the map below is the only place that says
 * what each role may do, so a new platform screen or action must name its permission here.
 */
export const PLATFORM_ROLES = ["owner", "admin", "finance", "support"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  owner: "Owner",
  admin: "Admin",
  finance: "Keuangan",
  support: "Dukungan",
};

export type PlatformPermission =
  | "platform.dashboard.read"
  | "platform.merchants.read"
  | "platform.merchants.manage"
  | "platform.sales.read"
  | "platform.people.read"
  | "platform.people.manage"
  | "platform.people.reset"
  | "platform.roles.manage"
  | "platform.settings.manage"
  | "platform.activity.read"
  | "platform.support.enter"
  | "platform.payments.read"
  | "platform.finance.read"
  | "platform.finance.manage"
  | "platform.finance.approve";

const OWNER: readonly PlatformPermission[] = [
  "platform.dashboard.read",
  "platform.merchants.read",
  "platform.merchants.manage",
  "platform.sales.read",
  "platform.people.read",
  "platform.people.manage",
  "platform.people.reset",
  "platform.roles.manage",
  "platform.settings.manage",
  "platform.activity.read",
  "platform.support.enter",
  "platform.payments.read",
  "platform.finance.read",
  "platform.finance.manage",
  "platform.finance.approve",
];

const ROLE_PERMISSIONS: Record<PlatformRole, ReadonlySet<PlatformPermission>> = {
  owner: new Set(OWNER),
  // No finance, no role changes.
  admin: new Set(OWNER.filter((p) => !p.startsWith("platform.finance.") && p !== "platform.roles.manage")),
  finance: new Set<PlatformPermission>([
    "platform.dashboard.read",
    "platform.merchants.read",
    "platform.sales.read",
    "platform.activity.read",
    "platform.payments.read",
    "platform.finance.read",
    "platform.finance.manage",
  ]),
  // Sees merchants and order counts, never money.
  support: new Set<PlatformPermission>(["platform.dashboard.read", "platform.merchants.read", "platform.people.read", "platform.people.reset", "platform.support.enter"]),
};

/** A platform admin with no stored role (an account made before roles) is read as `admin`, which has no finance access. */
export function effectivePlatformRole(role: string | null | undefined): PlatformRole {
  return (PLATFORM_ROLES as readonly string[]).includes(role ?? "") ? (role as PlatformRole) : "admin";
}

export function hasPlatformPermission(role: string | null | undefined, permission: PlatformPermission): boolean {
  return ROLE_PERMISSIONS[effectivePlatformRole(role)].has(permission);
}

/** Merchant permissions that show or move money. A support admin works inside a merchant without them (ADR-114). */
const MERCHANT_MONEY_PERMISSIONS: ReadonlySet<string> = new Set([
  "report.read",
  "report.close_day",
  "payment.config",
  "payment.take",
  "recon.read",
  "recon.upload",
  "expense.manage",
  "charge.config",
  "integration.manage",
]);

/**
 * The merchant permissions a platform admin gets inside a merchant: all of them, except `finance.*` for everyone
 * (ADR-113) and the money ones for a role without `platform.sales.read` (support).
 */
export function platformMerchantPermissions(role: string | null | undefined, codes: Iterable<string>): Set<string> {
  const sees = hasPlatformPermission(role, "platform.sales.read");
  const out = new Set<string>();
  for (const code of codes) {
    if (code.startsWith("finance.")) continue;
    if (!sees && MERCHANT_MONEY_PERMISSIONS.has(code)) continue;
    out.add(code);
  }
  return out;
}

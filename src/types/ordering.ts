export type ServiceMode = "DINE_IN" | "TAKEAWAY";

export type PaymentChannel = "QRIS" | "GOPAY" | "SHOPEEPAY" | "DANA" | "OVO" | "VIRTUAL_ACCOUNT";

export interface TenantTheme {
  primary: string;
  primaryStrong: string;
  accent: string;
  canvas: string;
  surface: string;
  ink: string;
  mutedInk: string;
}

export interface TenantConfig {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  locationName: string;
  currency: "IDR";
  theme: TenantTheme;
  serviceModes: ServiceMode[];
  paymentChannels: PaymentChannel[];
  preview: boolean;
}

/** Where a guest's visit came from: a table QR, a store's takeaway link, or the plain menu link. */
export interface OrderEntry {
  storeId: string;
  storeCode: string;
  table: { id: string; code: string; area: string | null } | null;
}

export interface ModifierOption {
  id: string;
  name: string;
  priceDeltaRupiah: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  helperText: string;
  minSelections: number;
  maxSelections: number;
  modifierOptions: ModifierOption[];
}

export interface MenuItem {
  id: string;
  tenantId: string;
  categoryId: string;
  /** Top-level menu section, such as "Foods" or "Cold Drinks". */
  section: string;
  name: string;
  description?: string;
  priceRupiah: number;
  artworkTone: "terracotta" | "gold" | "sage" | "plum";
  imageSrc: string;
  animatedImageSrc?: string;
  imageAlt: string;
  imageSource: "MERCHANT" | "GENERATED";
  /** False when imageSrc is a shared section picture rather than a photo of this dish. */
  hasDishPhoto: boolean;
  animationVariant: "drift" | "lift" | "glow";
  available: boolean;
  stockLabel?: string;
  modifierGroups: ModifierGroup[];
}

export interface MenuCategory {
  id: string;
  name: string;
  section?: string;
}

/** When the cart holds a dish from `whenSection`, suggest dishes from `suggestSections`. */
export interface PairingRule {
  whenSection: string;
  suggestSections: string[];
}

export interface MenuSnapshot {
  id: string;
  tenantId: string;
  source: "FIXTURE" | "ESB" | "DATABASE";
  categories: MenuCategory[];
  menuItems: MenuItem[];
  /** Dishes the store wants shown first. Set by the merchant, never inferred. */
  featuredMenuItemIds: string[];
  pairingRules: PairingRule[];
}

export interface SelectedModifierOption {
  modifierGroupId: string;
  modifierGroupName: string;
  modifierOptionId: string;
  modifierOptionName: string;
  priceDeltaRupiah: number;
}

export interface CartLine {
  id: string;
  tenantId: string;
  menuSnapshotId: string;
  menuItemId: string;
  menuItemName: string;
  basePriceRupiah: number;
  quantity: number;
  selectedModifierOptions: SelectedModifierOption[];
  note: string;
}

export interface CartState {
  tenantId: string;
  serviceMode: ServiceMode | null;
  lines: CartLine[];
}

export interface DemoOrder {
  id: string;
  tenantId: string;
  amountRupiah: number;
  paymentChannel: PaymentChannel;
  status: "DEMO_VERIFIED";
}

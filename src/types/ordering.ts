import type { ArtKind } from "@/lib/menu/art-kind";
import type { TagColor } from "@/lib/menu/tag-palette";
import type { FormField } from "@/lib/ordering/forms";

export type ServiceMode = "DINE_IN" | "TAKEAWAY";

export type PaymentChannel = "QRIS" | "GOPAY" | "SHOPEEPAY" | "DANA" | "OVO" | "VIRTUAL_ACCOUNT" | "CARD" | "CASHAC";

export interface TenantTheme {
  primary: string;
  primaryStrong: string;
  accent: string;
  canvas: string;
  surface: string;
  ink: string;
  mutedInk: string;
}

/** A merchant's brand as guests see it (ADR-023). */
export interface TenantBrand {
  tagline: string | null;
  logoUrl: string | null;
  markUrl: string | null;
  /** The visited store's cover photo. */
  coverUrl: string | null;
  displayFont: "classic" | "modern" | "warm" | "bold";
  /** How the merchant addresses guests, e.g. "Kak". */
  salutation: string | null;
  instagram: string | null;
  tiktok: string | null;
  whatsapp: string | null;
  websiteUrl: string | null;
  mapsUrl: string | null;
  /** The shared `--brand-*` variables plus the display font, set on the guest page's root. */
  cssVars: Record<string, string>;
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
  /** Order totals each payment channel accepts, from the store's settings in Studio; absent means no limit. */
  paymentLimits?: Partial<Record<PaymentChannel, AmountRange[]>>;
  /** The banks (`bca`, `bni`) the store makes a virtual account at, in the order Studio set; empty when it offers none. */
  paymentBanks?: string[];
  preview: boolean;
  /** Absent for the static fixture tenant. */
  brand?: TenantBrand;
  /**
   * How each service mode is paid, from the store's channel settings: at the counter, on the table's
   * open bill, or online first. Absent for the fixture tenant, whose checkout is a demo.
   */
  guestPayment?: Partial<Record<ServiceMode, GuestPayment>>;
  /**
   * Test mode from Studio's "Coba" (ADR-058): "on" places test orders, paid at the counter, whatever the
   * store's hours; "ended" means the pass ran out or is for another store, so ordering is refused.
   */
  testMode?: "on" | "ended";
  /** Whether checkout must have the guest's name and phone number, from the store's settings (#164); absent means both optional. */
  contact?: { nameRequired: boolean; phoneRequired: boolean; /** Absent on older pages: shown. */ nameShown?: boolean; phoneShown?: boolean };
  /** Service modes on which `contact` does not apply: every mode at a table QR, and dine in from a table QR at a counter dine-in store (#139). */
  contactExemptModes?: ServiceMode[];
  /** "Nomor buzzer" at checkout (ADR-098); absent when the store does not ask. Not asked on `contactExemptModes` or for a scheduled pickup. */
  buzzer?: { mode: "optional" | "required"; max: number };
  /** The store's top buzzer number whatever the switch says; absent for the static fixture tenant. */
  buzzerMax?: number;
  /** Questions the merchant asks at checkout on each service mode, such as a room number (ADR-038). */
  forms?: Partial<Record<ServiceMode, FormField[]>>;
  /**
   * The merchant's payment gateway for orders paid online first (ADR-034): only what a browser may
   * know. Absent when no account is connected; pay-first channels are then paid at the counter (ADR-034).
   */
  onlinePayment?: { provider: "midtrans" | "servana_pay"; clientKey: string; scriptUrl: string };
  /** The merchant's "Back URL": an https link to its own site, shown as "Kembali ke <host>". */
  backUrl?: string | null;
}

export type GuestPayment = "counter" | "bill" | "online";

/** Where a guest's visit came from: a table QR, a store's takeaway link, or the plain menu link. */
export interface OrderEntry {
  storeId: string;
  storeCode: string;
  table: { id: string; code: string; area: string | null } | null;
  /** The merchant's own link at a merchant with several stores, so the guest may pick another store. */
  canSwitchStore?: boolean;
  /** The store's order mode the link opened, such as "Room Service"; it orders on its base channel. */
  modeName?: string;
  /** The order mode of the link, sent back with the cart so another tab's mode is caught (#487). */
  modeId?: string;
  /** At a table QR: what the guest may ask staff for from the table, set per store in Studio. */
  tableService?: TableServiceOptions;
  /**
   * "Jumlah maksimal per item" at this store: the most of one dish across the cart. The server refuses more (#216);
   * the page caps its buttons so the guest never gets that far. Absent on the demo menu: no cap.
   */
  maxQtyPerItem?: number;
  /**
   * False when the store turned "Tamu boleh menulis catatan untuk dapur" off: the page shows no note
   * field, since the server refuses a note then (#367). Absent means notes are allowed, the default.
   */
  itemNotes?: boolean;
  /**
   * A paid order's struk goes to the WhatsApp number given at checkout at this store (#592): its
   * "Kirim struk digital lewat" is WhatsApp and WhatsApp can send. Absent when it does not.
   */
  whatsAppReceipt?: true;
}

export interface TableServiceOptions {
  callWaiter: boolean;
  /** Kak Servi's «Panggil staf» may show: the call service above is on and the branch's Studio switch is on (ROB-01d). */
  callStaff: boolean;
  requestBill: boolean;
  /** The store runs an open bill, so the guest can read the table's running bill. */
  openBill: boolean;
}

export type TableServiceType = "call_waiter" | "request_bill";

/** What the table's page shows: the switches, requests staff have not finished yet, and the open bill. */
export interface GuestTableService extends TableServiceOptions {
  table: { code: string; area: string | null };
  pending: { type: TableServiceType; requestedAt: string }[];
  /** Only at an open-bill store; null there when the table has no bill yet. */
  bill: GuestTableBill | null;
}

/** The table's running bill as any guest at the table may see it: no names, phone numbers or payment references. */
export interface GuestTableBill {
  status: "open" | "bill_requested" | "paid" | "closed";
  rounds: {
    id: string;
    label: string;
    placedAt: string;
    items: { name: string; qty: number; options: string[]; lineTotal: number }[];
  }[];
  /** Charges added on top of the prices; together they make chargeTotal. */
  charges: { name: string; amount: number }[];
  /** Charges already inside the prices (and so inside subtotal), shown for information only. */
  includedCharges: { name: string; amount: number }[];
  /** grandTotal minus (subtotal - discountTotal + chargeTotal): the store's rounding, often 0. */
  roundingAmount: number;
  subtotal: number;
  discountTotal: number;
  chargeTotal: number;
  grandTotal: number;
  paidTotal: number;
  outstanding: number;
}

/** Whether guests can order at the store right now. The menu is shown either way. */
export interface OrderingAvailability {
  /** "view_only" is the e-menu: guests see the menu and order at the cashier. */
  mode: "order" | "view_only";
  open: boolean;
  /** "no_payment": no gateway and no way to take money at the till, so nothing can be ordered (#201). */
  reason?: "closed_day" | "outside_hours" | "paused" | "no_payment";
  /** The merchant's own note while the store is paused or closed today, shown as written in both languages. */
  message?: string;
}

/*
 * Menu text comes in Indonesian (`name`, `description`), the canonical text that orders, receipts and
 * the POS keep, and optionally in English (`nameEn`, `descriptionEn`, ADR-042). The guest page picks
 * one per field with `localizeMenu` in `src/lib/ordering/menu-locale.ts`.
 */
export interface ModifierOption {
  id: string;
  name: string;
  nameEn?: string;
  priceDeltaRupiah: number;
  /** How many times one portion may take the option (Studio's "Boleh diambil berapa kali"); absent means once (#447). */
  maxQty?: number;
  /** The still photo of the option's dish (its primary photo), when it has one. Absent means none (ORD-13). */
  images?: string[];
  /** The kind of sample picture of the option's dish category when it has no photo; absent means "umum" (ORD2-15b). */
  artKind?: ArtKind;
  /** Picked when the dish's sheet opens (Studio's "Langsung terpilih"); absent means not (#447). */
  isDefault?: true;
  /**
   * The groups of the option's own dish (level 2 and deeper), shown under the option once it is picked.
   * Absent when there are none. The server sends them only as deep as a guest order may go (#364).
   */
  modifierGroups?: ModifierGroup[];
}

export interface ModifierGroup {
  id: string;
  name: string;
  nameEn?: string;
  helperText: string;
  minSelections: number;
  maxSelections: number;
  modifierOptions: ModifierOption[];
}

/** One photo of a dish. `still` is always safe to show; `animated` is set only for an animated photo. */
export interface DishImage {
  still: string;
  animated?: string;
  /** Length of one loop in ms; absent for a file uploaded before it was stored, which guests treat as 5 s. */
  durationMs?: number;
  alt: string;
}

export interface MenuItem {
  id: string;
  tenantId: string;
  categoryId: string;
  /** Top-level menu section, such as "Foods" or "Cold Drinks". */
  section: string;
  name: string;
  nameEn?: string;
  description?: string;
  descriptionEn?: string;
  priceRupiah: number;
  artworkTone: "terracotta" | "gold" | "sage" | "plum";
  imageSrc: string;
  animatedImageSrc?: string;
  /**
   * Every photo of the dish, cover first and then by Studio order, at most six. Absent on the fixture
   * menu, where `imageSrc` is the only photo. Read by the v2 gallery (ORD2-12b).
   */
  images?: DishImage[];
  imageAlt: string;
  imageSource: "MERCHANT" | "GENERATED";
  /** False when imageSrc is a shared section picture rather than a photo of this dish. */
  hasDishPhoto: boolean;
  /** The kind of sample picture of the dish's category, shown when it has no photo; absent means "umum" (ORD2-15b). */
  artKind?: ArtKind;
  animationVariant: "drift" | "lift" | "glow";
  available: boolean;
  stockLabel?: string;
  modifierGroups: ModifierGroup[];
  /**
   * The promo running on this dish now, from Studio. `priceRupiah` is set only when the server will
   * sell one portion at that price to any guest (no minimum, membership or per-guest limit).
   */
  promo?: { name: string; priceRupiah: number | null };
  /** The merchant's labels on this dish (ids in `MenuSnapshot.tags`), at most 3. Absent on the fixture menu. */
  tagIds?: string[];
}

/** A dish label written by the merchant in Studio, such as "Pedas" (#121). */
export interface MenuTag {
  id: string;
  name: string;
  nameEn: string | null;
  /** A key of `TAG_PALETTE` in `src/lib/menu/tag-palette.ts`. */
  color: TagColor;
}

export interface MenuCategory {
  id: string;
  name: string;
  nameEn?: string;
  section?: string;
}

/** When the cart holds a dish from `whenSection`, suggest dishes from `suggestSections`. */
interface PairingRule {
  whenSection: string;
  suggestSections: string[];
  /** Category ids from Studio. Two categories may share a name, so rules from the database match on these. */
  whenCategoryId?: string;
  suggestCategoryIds?: string[];
}

export interface MenuSnapshot {
  id: string;
  tenantId: string;
  source: "FIXTURE" | "DATABASE";
  categories: MenuCategory[];
  menuItems: MenuItem[];
  /** Dishes the store wants shown first. Set by the merchant, never inferred. */
  featuredMenuItemIds: string[];
  /** Dishes this branch really sold most in the last 30 days, best first (ROB-11); empty or absent without enough paid orders. Feeds Kak Servi's quick chips only. */
  topSellerItemIds?: string[];
  pairingRules: PairingRule[];
  /** Labels on at least one dish of this menu, in the merchant's order. Absent on the fixture menu. */
  tags?: MenuTag[];
}

export interface SelectedModifierOption {
  modifierGroupId: string;
  modifierGroupName: string;
  modifierOptionId: string;
  modifierOptionName: string;
  priceDeltaRupiah: number;
  /** The options this one was picked under, outermost first; absent at level 1 (#364). */
  parentOptionIds?: string[];
  /** How many of the option one unit of its parent takes, when more than 1; absent means 1 (#447). */
  quantity?: number;
}

export interface AmountRange {
  min: number | null;
  max: number | null;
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

/** Every status an order row can hold: the CHECK on orders.status (0001_initial_schema.sql). */
const ORDER_STATUSES = ["pending_payment", "expired", "placed", "sent_to_pos", "pos_failed", "preparing", "ready", "completed", "cancelled", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Reads orders.status as the union; a value outside the CHECK means the schema and this list drifted, so it throws. */
export function orderStatus(value: string): OrderStatus {
  if ((ORDER_STATUSES as readonly string[]).includes(value)) return value as OrderStatus;
  throw new Error(`Unknown order status: ${value}`);
}

/** A guest order the server saved, as the guest may see it. */
export interface PlacedOrder {
  id: string;
  orderNo: string;
  queueNumber: string | null;
  /** The pager number the guest typed at checkout (ADR-098); null or absent when there is none. */
  buzzerNumber?: number | null;
  channel: string;
  tableCode: string | null;
  status: string;
  paymentStatus: string;
  subtotal: number;
  /** Everything taken off: promos (ADR-044), a member's voucher (ADR-035) and cashier discounts. */
  discountTotal: number;
  /** Each discount on the order, summed over its lines; `code` is the voucher code, null for a promo. */
  discounts: { name: string; code: string | null; amount: number }[];
  chargeTotal: number;
  roundingAmount: number;
  grandTotal: number;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  items: PlacedOrderItem[];
  placedAt: string;
  /** When a scheduled takeaway order is picked up, with the store's zone to show it in; null = as soon as ready. */
  pickup: { at: string; timeZone: string } | null;
  /** The newest online payment of an order paid online first; null for counter and open-bill orders. */
  payment: OrderPayment | null;
  /** On a cancelled order: whether the store cancelled it (with its reason) or its payment ended. Absent from older pages. */
  cancellation?: { by: "store" | "payment"; reason: string | null } | null;
  /** Rupiah of the order's refunds not yet returned (a card or QRIS refund waits for staff). Absent from older pages. */
  refundPending?: number;
  /** The server's answer to "nothing to pay" (`nothingDue` in lib/ordering/nothing-due.ts, #534). Absent from older pages. */
  nothingDue?: boolean;
}

/** One dish of a placed order, named as the order saved it (Indonesian). */
export interface PlacedOrderItem {
  name: string;
  qty: number;
  lineTotal: number;
  options: string[];
  /**
   * For each of `options`, the index in `options` of the option it was picked under; null at level 1.
   * Lets the success and status pages step nested picks in (#364). Absent from older pages: all level 1.
   */
  optionParents?: (number | null)[];
  /** For each of `options`, how many of it one unit of its parent takes (3 for "3× A"); absent means 1 each (#526). */
  optionQtys?: number[];
  note: string | null;
  /**
   * The same names in English, each falling back to the saved name, for a guest on EN; null when
   * nothing in the line has English. Display only: the order keeps the saved names.
   */
  en?: { name: string; options: string[] } | null;
}

/** One pickup slot the server offers for a scheduled takeaway order (ADR-043). */
export interface PickupSlot {
  /** The instant, ISO; sent back as `scheduledFor`. */
  at: string;
  /** The store's local date and time. */
  date: string;
  time: string;
}

/** An online payment as the guest's browser sees it: enough to open the payment page, nothing secret. */
interface OrderPayment {
  paymentId: string;
  status: "pending" | "paid" | "expired" | "failed" | "cancelled";
  /** Set only while the payment can still be paid. */
  token: string | null;
  redirectUrl: string | null;
  expiresAt: string | null;
  /** What the guest chose: `qris`, `va_bca`, `ovo`; null for an older payment. */
  method?: string | null;
}

/** The server's price for the cart, shown at checkout before the order is sent. */
export interface OrderQuote {
  subtotal: number;
  /** Promos the server applies to this cart now (ADR-044); the voucher is in `discount`, not here. */
  discounts: { name: string; amount: number }[];
  /** Everything taken off: the promos and the voucher. */
  discountTotal: number;
  /** Member-only promos this cart would get: checked against the phone when the order is sent, not in the total. */
  memberPromotions: string[];
  /** The member's voucher, priced by the server; null without one. It takes the bill promo's place (ADR-044). */
  discount?: { code: string; name: string; amount: number } | null;
  /** Why the voucher asked for does not apply; the quote is then without it. */
  voucherError?: { code: string; message: string } | null;
  charges: { name: string; amount: number; isInclusive: boolean }[];
  roundingAmount: number;
  grandTotal: number;
  payment: "counter" | "bill" | "online";
  /** The priced total is Rp0: checkout asks for no payment and opens none (#534, #547). Absent from older servers. */
  nothingDue?: boolean;
  minOrderAmount: number;
  /** Pickup slots when the store takes scheduled takeaway orders; null otherwise. */
  preorder: { timeZone: string; slots: PickupSlot[] } | null;
  /** The server's price for each cart line, in cart order, adding up to `subtotal` (#389). */
  lineTotals?: number[];
}

/**
 * A promo banner running at the guest's store now (ADR-039). The server sends only banners inside
 * their schedule; the link is a dish or category id from the same menu, or null.
 */
export interface GuestBanner {
  id: string;
  name: string;
  imageUrl: string;
  link: { kind: "dish" | "category"; id: string } | null;
}

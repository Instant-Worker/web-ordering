import type { EmailBrand } from "@/lib/crm/email-html";
import type { ReceiptDetail } from "@/lib/crm/receipt-detail";

/**
 * What the rest of the platform hands to CRM. These are the only shapes that cross the module
 * boundary (ADR-018); the ordering side builds them from its own tables.
 */

export type OrderSource = "web" | "qr_table" | "kiosk" | "console" | "aggregator" | "pos" | "whatsapp";
export const ORDER_SOURCES: readonly OrderSource[] = ["web", "qr_table", "kiosk", "console", "aggregator", "pos", "whatsapp"];

export type IdentifiedBy =
  | "member_qr"
  | "phone_otp"
  | "phone_typed"
  | "email_typed"
  | "receipt_phone"
  | "staff"
  | "none";

export interface OrderSnapshotItem {
  id: string;
  parentId: string | null;
  dishId: string;
  customizationOptionId: string | null;
  depth: number;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

/** An order as it stands now. CRM applies it as a state, so sending it twice changes nothing. */
export interface OrderSnapshot {
  merchantId: string;
  orderId: string;
  storeId: string;
  orderNo: string;
  source: OrderSource;
  channel: string;
  deviceId: string | null;
  status: string;
  paymentStatus: string;
  contact: { phone: string | null; email: string | null; name: string | null } | null;
  identifiedBy?: IdentifiedBy;
  subtotal: number;
  discountTotal: number;
  grandTotal: number;
  /** Refunds that succeeded. */
  refundedAmount: number;
  orderedAt: Date;
  completedAt: Date | null;
  /** Items that were not voided. */
  items: OrderSnapshotItem[];
  /** The table bill the order is paid on: one bill's orders of one customer earn once (#611). */
  billId?: string | null;
  /** Who a message about this order says it is from ({{cabang}}, ADR-069). */
  senderName?: string;
  /**
   * WhatsApp receipts due for this order (#402), decided by the ordering side: the number and the link
   * to the receipt. CRM queues each one once per order and number.
   */
  receipts?: { phone: string; link: string; bill?: { label: string; total: number } }[];
  /**
   * The struk email's detail, built by the ordering side whenever a struk is due: the order's lines and
   * totals, or for a table bill every order of the bill, with the same link as the WhatsApp struk.
   * Left out when the merchant turned the struk email off (`merchant_settings.email_receipts_enabled`).
   */
  emailReceipt?: ReceiptDetail;
}

/**
 * Who a CRM message says it is from ({{cabang}}, ADR-069, PM answer of #400): with one store, the
 * store's name; with several, the merchant's name; with several brands (ADR-049), the brand of the
 * store the customer last ordered at. `byStore` is empty unless brands apply.
 */
export interface SenderNames {
  fallback: string;
  byStore: Record<string, string>;
}

/** The ordering side's answer to "who is this merchant's sender", asked once per merchant per run. */
export type SenderNamesLookup = (merchantId: string) => Promise<SenderNames>;

/** A store's details for the footer of a CRM email (#535). */
export interface EmailStoreContact {
  address: string | null;
  phone: string | null;
}

/** Who a CRM email says it is from: the sender names (ADR-069) and the active stores' address and phone. */
export interface EmailSender {
  names: SenderNames;
  stores: Record<string, EmailStoreContact>;
  /** The oldest active store, for a customer who never ordered or whose store closed. */
  firstStoreId: string | null;
  /** The main brand's name, logo, colours and links for the HTML email (#539); null shows the sender name in Servana's colours. */
  brand?: EmailBrand | null;
  /** The merchant's https ordering page, for a promo's "Pesan sekarang" button; null leaves the button out. */
  orderUrl?: string | null;
}

/** The ordering side's answer to "who sends this merchant's email", asked once per merchant per run. */
export type EmailSenderLookup = (merchantId: string) => Promise<EmailSender>;

/**
 * The owner's test list (ADR-079): the only addresses a test customer is ever written to. It is not a
 * CRM list: the WhatsApp numbers on the daily summary that agreed to receive messages, and the email
 * addresses of the merchant's Owner accounts. Phones in E.164, emails lowercased.
 */
export interface TestList {
  phones: ReadonlySet<string>;
  emails: ReadonlySet<string>;
}

/** The platform's answer to "where may this merchant's test customers be written to", once per merchant per run. */
export type TestListLookup = (merchantId: string) => Promise<TestList>;

/** A dish as the menu offers it at one store and channel right now, for recommendations. */
export interface CatalogDish {
  id: string;
  name: string;
  price: number;
  categoryIds: string[];
  imageUrl: string | null;
  available: boolean;
}

export interface CartLine {
  dishId: string;
  qty: number;
  lineTotal: number;
  optionIds: string[];
}

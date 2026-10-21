/**
 * Whether the order sheet offers "Cetak ulang dapur". A guest order paid per order at the counter reaches
 * the kitchen only once it is paid (#442), so the sheet does not offer a reprint while it waits (#523);
 * the server refuses one too. A cancelled or expired order has nothing for the kitchen, and the server
 * refuses its reprint before anything else (#534). An older server sends no flag: the button stays and
 * the server decides.
 */
export function canReprintKitchen(order: { status?: string; kitchenAwaitsPayment?: boolean }): boolean {
  if (order.status === "cancelled" || order.status === "expired") return false;
  return !order.kitchenAwaitsPayment;
}

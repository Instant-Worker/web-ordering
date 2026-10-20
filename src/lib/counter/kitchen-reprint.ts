/**
 * Whether the order sheet offers "Cetak ulang dapur". A guest order paid per order at the counter reaches
 * the kitchen only once it is paid (#442), so the sheet does not offer a reprint while it waits (#523);
 * the server refuses one too. An older server sends no flag: the button stays and the server decides.
 */
export function canReprintKitchen(order: { kitchenAwaitsPayment?: boolean }): boolean {
  return !order.kitchenAwaitsPayment;
}

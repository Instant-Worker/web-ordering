/**
 * The store's "Jumlah maksimal per item" counts the dish across every line of one order, whatever its
 * note or choices: a line is split by both, and the kitchen reads the setting per dish (#216). Guest
 * orders and Counter's own orders check it with this one rule (#272). Pure, so both sides share it.
 */
export function firstDishOverLimit(items: readonly { dishId: string; qty: number }[], maxQty: number): { dishId: string; qty: number } | null {
  const perDish = new Map<string, number>();
  for (const item of items) perDish.set(item.dishId, (perDish.get(item.dishId) ?? 0) + item.qty);
  for (const [dishId, qty] of perDish) if (qty > maxQty) return { dishId, qty };
  return null;
}

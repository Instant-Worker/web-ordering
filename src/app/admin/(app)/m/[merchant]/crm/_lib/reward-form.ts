/** What the "Tambah hadiah" card starts with, before any tap (#558): the first chip and the preset points. */
export function initialRewardForm(card: { choices: { id: string }[]; pointsCost: number } | null): { dishId: string; points: string } {
  return { dishId: card?.choices[0]?.id ?? "", points: String(card?.pointsCost ?? "") };
}

/** Whether "Tambah hadiah" can be pressed: an item is picked and nothing is saving. */
export function canAddReward(dishId: string, pending: boolean): boolean {
  return Boolean(dishId) && !pending;
}

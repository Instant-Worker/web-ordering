/**
 * The arithmetic of the Hasil report (ROB-06b, ADR-107): the lift in order value per order with a 95 percent interval,
 * and the decision rule R3. Pure, so it is tested against known figures. No random numbers: the same data always gives
 * the same report.
 *
 * Why Welch's difference of two means and not a bootstrap: the database already hands over count, mean and variance per
 * arm, so no raw order is loaded, the answer does not move between page loads (a bootstrap needs a seed), and the
 * unequal group sizes of a 50/25/25 split are exactly what Welch's version handles. Order values lean to the right, but
 * the rule needs 250 paid orders per arm (the PRD's sample size), where the mean of an arm is close enough to normal.
 */

/** Paid orders needed in every arm that is compared before the report says anything but "belum cukup data" (PRD ROB-06: 250 per arm for a 20 percent lift at 80 percent power). */
export const MIN_ORDERS_PER_ARM = 250;
/** R3 (ROB-08): the orders per session of an arm may not fall more than this many percentage points below control. */
export const MAX_CONVERSION_DROP_POINTS = 2;

/** Count, mean and sample variance of the value of the paid orders of one arm, in rupiah. */
export interface ValueMoments {
  n: number;
  mean: number;
  variance: number;
}

export interface Lift {
  /** Mean of the arm minus mean of control, in whole rupiah. */
  diff: number;
  low: number;
  high: number;
}

/** Two-sided 95 percent critical value of Student's t, by the Cornish-Fisher series around the normal one; within 0.2 percent from 5 degrees of freedom. */
export function tCritical95(df: number): number {
  const z = 1.959964;
  const d = Math.max(df, 1);
  const g1 = (z ** 3 + z) / 4;
  const g2 = (5 * z ** 5 + 16 * z ** 3 + 3 * z) / 96;
  const g3 = (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / 384;
  return z + g1 / d + g2 / d ** 2 + g3 / d ** 3;
}

/** The lift of `arm` over `control` with its 95 percent interval (Welch). Null when either side has fewer than two orders. */
export function welchLift(control: ValueMoments, arm: ValueMoments): Lift | null {
  if (control.n < 2 || arm.n < 2) return null;
  const a = arm.variance / arm.n;
  const c = control.variance / control.n;
  const diff = arm.mean - control.mean;
  const se = Math.sqrt(a + c);
  if (se === 0) return { diff: Math.round(diff), low: Math.round(diff), high: Math.round(diff) };
  const df = (a + c) ** 2 / (a ** 2 / (arm.n - 1) + c ** 2 / (control.n - 1));
  const margin = tCritical95(df) * se;
  return { diff: Math.round(diff), low: Math.round(diff - margin), high: Math.round(diff + margin) };
}

export interface ArmFigures extends ValueMoments {
  sessions: number;
  /** Orders placed by the arm's guests, paid or not. */
  orders: number;
}

export type VerdictKind = "insufficient" | "proven" | "not_proven";
export interface Verdict {
  kind: VerdictKind;
  /** A neutral sentence; it states the rule that was applied, not a claim to sell. */
  sentence: string;
}

/** Whole rupiah with a sign for a negative amount, for a sentence. */
export const signedRupiah = (n: number) => `${n < 0 ? "-" : ""}Rp${Math.abs(n).toLocaleString("id-ID")}`;

/** R3: continue when the lower bound of the 95 percent interval of the lift is above zero and orders per session did not fall more than 2 points. Below the minimum sample it says so and decides nothing. */
export function decide(control: ArmFigures, arm: ArmFigures): Verdict {
  if (control.n < MIN_ORDERS_PER_ARM || arm.n < MIN_ORDERS_PER_ARM) {
    return { kind: "insufficient", sentence: `Belum cukup data. Perlu paling sedikit ${MIN_ORDERS_PER_ARM} pesanan lunas di tiap kelompok; sekarang pembanding ${control.n} dan kelompok ini ${arm.n}.` };
  }
  const lift = welchLift(control, arm);
  if (!lift || control.sessions === 0 || arm.sessions === 0) return { kind: "insufficient", sentence: "Belum cukup data. Sesi belum tercatat di kedua kelompok." };
  const dropPoints = (control.orders / control.sessions - arm.orders / arm.sessions) * 100;
  // The epsilon keeps an exact 2.0-point drop (50% to 48%) from tipping over on floating point.
  if (dropPoints > MAX_CONVERSION_DROP_POINTS + 1e-9) {
    return { kind: "not_proven", sentence: `Tidak terbukti. Pesanan per sesi turun ${dropPoints.toFixed(1).replace(".", ",")} poin dari pembanding, lebih dari batas ${MAX_CONVERSION_DROP_POINTS} poin.` };
  }
  if (lift.low > 0) {
    return { kind: "proven", sentence: `Terbukti. Batas bawah rentang 95 persen kenaikan nilai per pesanan ${signedRupiah(lift.low)}, di atas Rp0, dan pesanan per sesi tidak turun lebih dari ${MAX_CONVERSION_DROP_POINTS} poin.` };
  }
  return { kind: "not_proven", sentence: `Tidak terbukti. Rentang 95 persen kenaikan nilai per pesanan ${signedRupiah(lift.low)} sampai ${signedRupiah(lift.high)} masih memuat Rp0 atau berada di bawahnya.` };
}

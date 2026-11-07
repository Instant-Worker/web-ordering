/** What this tab remembers about the add-on offers of one visit (sessionStorage; gone when the tab closes). */
export const offerKey = (slug: string, name: "shown" | "declined" | "accepted" | "picked") => `servana.${slug}.offer.${name}`;

export function readOffers(key: string): string[] {
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function writeOffers(key: string, values: string[]) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Without storage the offer simply may repeat.
  }
}

/** The offers the guest took, sent with the order so the sale is credited to them. */
export function acceptedOffers(slug: string): string[] {
  return typeof window === "undefined" ? [] : readOffers(offerKey(slug, "accepted")).slice(-5);
}

export interface ArmMemory {
  arm: "control" | "core" | "full";
  assignmentId: string;
}

const armKey = (slug: string) => `servana.${slug}.offer.arm`;

/** The arm the server gave this tab (ROB-06a); the assignment id goes with each order so its value counts for the arm. */
export function readArm(slug: string): ArmMemory | null {
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(armKey(slug)) ?? "null") as Partial<ArmMemory> | null;
    return parsed && (parsed.arm === "control" || parsed.arm === "core" || parsed.arm === "full") && typeof parsed.assignmentId === "string" ? { arm: parsed.arm, assignmentId: parsed.assignmentId } : null;
  } catch {
    return null;
  }
}

export function writeArm(slug: string, value: ArmMemory) {
  try {
    window.sessionStorage.setItem(armKey(slug), JSON.stringify(value));
  } catch {
    // Without storage the lookup repeats and the order carries no arm.
  }
}

/** The assignment id to send with an order, if the tab has one. */
export function armAssignmentId(slug: string): string | undefined {
  return typeof window === "undefined" ? undefined : readArm(slug)?.assignmentId;
}

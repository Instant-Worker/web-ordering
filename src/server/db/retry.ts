/** PostgreSQL's code for a transaction it rolled back to break a deadlock. */
const DEADLOCK_DETECTED = "40P01";

/**
 * Runs a whole transaction again when PostgreSQL chose it as a deadlock victim, after a short pause.
 * The victim was rolled back, so repeating it is safe. This happens when a migration locks tables while the
 * previous version still serves traffic (ADR-031), or when two writers lock rows in a different order.
 */
export async function retryOnDeadlock<T>(transaction: () => Promise<T>, attempts = 3, pauseMs = 25): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await transaction();
    } catch (error) {
      if ((error as { code?: string }).code !== DEADLOCK_DETECTED || attempt >= attempts) throw error;
      // A short, jittered pause that grows each try, so a lock held by a migration can clear first.
      await new Promise((resolve) => setTimeout(resolve, pauseMs * attempt * (1 + Math.random())));
    }
  }
}

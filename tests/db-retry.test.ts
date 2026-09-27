import { describe, expect, it } from "vitest";
import { retryOnDeadlock } from "@/server/db/retry";

const deadlock = () => Object.assign(new Error("deadlock detected"), { code: "40P01" });

describe("retryOnDeadlock", () => {
  it("runs the transaction again after a deadlock", async () => {
    let calls = 0;
    const result = await retryOnDeadlock(async () => {
      calls++;
      if (calls < 3) throw deadlock();
      return "saved";
    });
    expect(result).toBe("saved");
    expect(calls).toBe(3);
  });

  it("gives up after the last try", async () => {
    let calls = 0;
    await expect(
      retryOnDeadlock(async () => {
        calls++;
        throw deadlock();
      }),
    ).rejects.toMatchObject({ code: "40P01" });
    expect(calls).toBe(3);
  });

  it("waits longer before each new try", async () => {
    const started: number[] = [];
    await retryOnDeadlock(
      async () => {
        started.push(Date.now());
        if (started.length < 3) throw deadlock();
      },
      3,
      20,
    );
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(19);
    expect(started[2] - started[1]).toBeGreaterThanOrEqual(39);
  });

  it("does not repeat other errors", async () => {
    let calls = 0;
    await expect(
      retryOnDeadlock(async () => {
        calls++;
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }),
    ).rejects.toMatchObject({ code: "23505" });
    expect(calls).toBe(1);
  });
});

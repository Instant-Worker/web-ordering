import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: () => ({}) }));

const { GET } = await import("@/app/api/kds/board/route");
const { POST: advance } = await import("@/app/api/kds/advance/route");
const { POST: pair } = await import("@/app/api/kds/pair/route");

/* A kitchen screen has no staff session: without its cookie every call is refused before any query. */

describe("KDS screen API", () => {
  it("refuses the board and a move without the screen cookie", async () => {
    const board = await GET(new Request("http://x/api/kds/board"));
    expect(board.status).toBe(401);
    expect(board.headers.get("cache-control")).toBe("no-store");
    const move = await advance(new Request("http://x/api/kds/advance", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId: "x" }) }));
    expect(move.status).toBe(401);
  });

  it("asks for JSON when pairing, so a form on another site cannot pair a screen", async () => {
    const response = await pair(new Request("http://x/api/kds/pair", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "code=ABCDEFGH" }));
    expect(response.status).toBe(415);
  });
});

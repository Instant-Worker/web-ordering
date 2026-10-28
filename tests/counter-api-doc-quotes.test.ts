/**
 * Every sentence docs/COUNTER_API.md quotes is the sentence the code sends (Hermes on #609): the doc
 * promises Counter's refusals "word for word", and one drifted when ONE_VOUCHER_REFUSAL changed. The
 * table names each quote's source; a quote the table does not know fails too, so a new one is checked
 * from the day it is written.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

describe("docs/COUNTER_API.md quotes the code's own sentences", async () => {
  const { BILL_PROMO_REFUSAL, ONE_VOUCHER_REFUSAL, cashierRefusal, pointsShortRefusal } = await import("@/server/counter/member");
  const { APPROVAL_BASKET_CHANGED_MESSAGE, APPROVAL_OTHER_ACTION_MESSAGE } = await import("@/server/counter/approvals");
  const { REFUND_OFFLINE_MESSAGE, REFUND_PIN_MESSAGE } = await import("@/server/counter/refunds");
  const { memberPanelText, releasedHoldsNote } = await import("@/lib/counter/member-copy");

  // Sentences with a number are rendered with marker values the doc writes as N, RpX and RpY.
  const N = 7_777;
  const named = (text: string) => text.replace("Rp1.111", "RpX").replace("Rp2.222", "RpY").replace(N.toLocaleString("id-ID"), "N").replace(String(N), "N").trim();
  const code: Record<string, string> = {
    ONE_VOUCHER_REFUSAL,
    BILL_PROMO_REFUSAL,
    pointsShortRefusal: named(pointsShortRefusal(N)),
    "cashierRefusal(min_spend)": named(cashierRefusal("min_spend", "", { subtotal: 2_222, minSpend: 1_111 })),
    APPROVAL_BASKET_CHANGED_MESSAGE,
    APPROVAL_OTHER_ACTION_MESSAGE,
    REFUND_OFFLINE_MESSAGE,
    REFUND_PIN_MESSAGE,
    releasedHoldsNote: named(releasedHoldsNote(N)),
    replaceAsk: named(memberPanelText(undefined).replaceAsk(String(N))),
    billEarns: named(memberPanelText(undefined, true).billEarns("Rp1.111", 0)),
  };
  const doc = readFileSync("docs/COUNTER_API.md", "utf8");
  // A quoted sentence: in double quotes, with a letter and ending on . ! or ?. Request bodies are not sentences.
  const quotes = [...new Set([...doc.matchAll(/"([^"`\n]*\p{L}[^"`\n]*[.!?])"/gu)].map((m) => m[1]!))].filter((q) => !q.startsWith("..."));

  it("finds the quotes it checks", () => {
    expect(quotes.length).toBeGreaterThanOrEqual(Object.keys(code).length);
  });

  it.each(Object.entries(code))("quotes %s as the code sends it", (_name, sentence) => {
    expect(quotes).toContain(sentence);
  });

  it("knows the source of every quote", () => {
    const known = new Set(Object.values(code));
    expect(quotes.filter((q) => !known.has(q))).toEqual([]);
  });
});

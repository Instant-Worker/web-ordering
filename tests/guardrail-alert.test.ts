import { describe, expect, it } from "vitest";
import { buildAlert, parseOutput } from "../scripts/guardrail-alert-lib";

// Shape of `psql -A -F'|' -f scripts/guardrail-alert.sql`: 5-column summary, a TOP CATEGORIES table with 4 columns.
const OUT = `
=== WEEKLY SUMMARY ===
period|total_messages|g1_caught|g2_caught|pct_saved_quota
2026-10-31 to 2026-11-06|1200|600|600|50.0
(1 row)

=== TOP CATEGORIES (last 7 days) ===
category|layer|count|pct
complaint|reader|600|50.0
(1 row)

=== GAP CATEGORY SPIKE CHECK (this week vs last week) ===
category|this_week|last_week|pct_this|pct_last|status
complaint|1200|0|100.0||⚠️  SPIKE
off_topic|5|5|0.4|0.5|✓
(2 rows)

=== MODEL QUOTA (current month) ===
model_calls|monthly_limit|remaining|pct_used
4250|5000|750|85.0
(1 row)
`;

describe("guardrail alert", () => {
  it("reads the summary by column name and ignores later tables", () => {
    expect(parseOutput(OUT).summary).toEqual({ period: "2026-10-31 to 2026-11-06", total: 1200, g1: 600, g2: 600, pctSaved: 50 });
  });

  it("alerts on G2 share, spike from zero and quota", () => {
    const a = buildAlert(parseOutput(OUT));
    expect(a.alert).toBe(true);
    expect(a.description).toContain("baru (minggu lalu 0)");
    expect(a.description).not.toContain("Infinity");
    expect(a.description).toContain("G2 Tinggi");
    expect(a.description).toContain("Kuota Model");
  });

  it("sends an ok digest when nothing crossed a threshold", () => {
    const a = buildAlert({ spike: [], quota: { modelCalls: 10, limit: 5000, remaining: 4990, pctUsed: 0.2 }, summary: { period: "p", total: 100, g1: 10, g2: 5, pctSaved: 10 } });
    expect(a.alert).toBe(false);
    expect(a.title).toContain("harian");
  });
});

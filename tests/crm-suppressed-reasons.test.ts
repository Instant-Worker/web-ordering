import { describe, expect, it } from "vitest";
import { SUPPRESSED_REASONS, suppressedReasonLabel } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";
import { SUPPRESSED_REASON_CODES } from "@/server/crm/suppressed-reasons";

/*
 * Reviews of #546 and #565 (#562): the owner reads why a message was held in Indonesian, never as an
 * identifier. Every writer of crm_messages.suppressed_reason is typed with SuppressedReason, so walking
 * SUPPRESSED_REASON_CODES walks every reason the code can produce, not only the keys the map has.
 */
describe("suppressed reasons in the customer timeline", () => {
  it("labels every reason a writer can produce in Indonesian", () => {
    for (const reason of SUPPRESSED_REASON_CODES) {
      const label = suppressedReasonLabel(reason);
      expect(label, reason).not.toBe(reason);
      expect(label, reason).not.toMatch(/_/);
    }
    expect(Object.keys(SUPPRESSED_REASONS).sort()).toEqual([...SUPPRESSED_REASON_CODES].sort());
  });

  it("names the reasons #535 and erasure write", () => {
    expect(suppressedReasonLabel("email_bounced")).toBe("alamat email menolak pesan");
    expect(suppressedReasonLabel("email_complained")).toBe("alamat email menandai kami spam");
    expect(suppressedReasonLabel("customer_erased")).toBe("data pelanggan dihapus");
  });
});

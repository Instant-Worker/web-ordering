import { describe, expect, it } from "vitest";
import { SUPPRESSED_REASONS } from "@/app/admin/(app)/m/[merchant]/crm/_ui/format";

/* Review of #546 (minor 2, #562): the owner reads why an email was held in Indonesian, not as an identifier. */
describe("suppressed reasons in the customer timeline", () => {
  it("names the two email reasons #535 added", () => {
    expect(SUPPRESSED_REASONS.email_bounced).toBe("alamat email menolak pesan");
    expect(SUPPRESSED_REASONS.email_complained).toBe("alamat email menandai kami spam");
  });

  it("shows no raw identifier for any reason", () => {
    for (const label of Object.values(SUPPRESSED_REASONS)) expect(label).not.toMatch(/_/);
  });
});

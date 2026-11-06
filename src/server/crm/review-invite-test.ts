import type { CrmConn } from "./db";
import { CrmError } from "./errors";
import { REVIEW_INVITE_BODY } from "./review-invite";
import { ProviderError, ProviderNotConfigured, type MessageSender } from "./sender";
import { styleTestId } from "./style-test";
import { withStopLine } from "./wa-guard";
import { fillMessage, firstNameOrKak } from "@/lib/crm/fill-message";
import { chooseSender } from "@/server/whatsapp/choose-sender";

/*
 * "Kirim tes ke nomor uji" on the Ulasan Google card (#878): the invite exactly as a guest gets it
 * (the same text, the stop line the pipeline adds), for one branch with its saved review link, sent at
 * once to the staff member's own WhatsApp number that agreed to the daily summary. Nothing is queued and
 * no guest is involved, so it does not count as an invite and is not held by promo hours or the weekly cap.
 */

export interface ReviewInviteTestInput {
  merchantId: string;
  /** The branch's name, for {{cabang}}. */
  storeName: string;
  /** The branch's saved review link; null when none is saved. */
  link: string | null;
  /** The staff member's own number (E.164), from `loadOwnWhatsAppNumber`. */
  to: string;
  firstName: string;
  nonce: string;
  now: Date;
  env?: Record<string, string | undefined>;
  /** Spends one of the person's tests right before the provider; `release` gives it back when the provider refuses. */
  spend?: () => Promise<{ allowed: boolean; release?: () => Promise<void> }>;
}

/** The text of the test: the invite body filled with the branch and its link, then the stop line. */
export function reviewInviteTestBody(input: { firstName: string; storeName: string; link: string }): string {
  return withStopLine(fillMessage(REVIEW_INVITE_BODY, { nama: firstNameOrKak(input.firstName), cabang: input.storeName, link: input.link }));
}

/** Sends the test, or throws a CrmError the card shows as written. */
export async function sendReviewInviteTest(db: CrmConn, sender: MessageSender | null, input: ReviewInviteTestInput): Promise<void> {
  if (!input.link) throw new CrmError("Isi dan simpan link ulasan cabang ini dulu, baru bisa kirim tes.");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(input.nonce)) throw new CrmError("Muat ulang halaman, lalu coba lagi.");
  const chosen = await chooseSender(db, { merchantId: input.merchantId, purpose: "transactional", kind: "style_test", now: input.now }, { shared: { sender, guard: null }, env: input.env ?? process.env });
  if (!chosen.ok) throw new CrmError("WhatsApp belum tersambung. Kirim tes bisa dipakai setelah tersambung.");
  const body = reviewInviteTestBody({ firstName: input.firstName, storeName: input.storeName, link: input.link });
  let release: (() => Promise<void>) | undefined;
  try {
    if (input.spend) {
      const spent = await input.spend();
      if (!spent.allowed) throw new CrmError("Sudah 10 tes dalam satu jam. Coba lagi nanti.");
      release = spent.release;
    }
    await chosen.sender.send({ id: styleTestId(input.merchantId, `review-invite:${input.nonce}`), channel: "whatsapp", to: input.to, subject: null, body, purpose: "transactional" });
  } catch (error) {
    // Nothing went out: the test is given back.
    if (error instanceof ProviderNotConfigured || error instanceof ProviderError) await release?.();
    if (error instanceof ProviderNotConfigured) throw new CrmError(`WhatsApp belum siap mengirim: ${error.message}`);
    if (error instanceof ProviderError) throw new CrmError("Tes belum terkirim: WhatsApp menolak pesannya. Coba lagi nanti.");
    throw error;
  }
}

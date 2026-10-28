import { describe, expect, it } from "vitest";
import { TEMPLATE_VARIABLES, renderTemplate, validateTemplate } from "@/server/crm/messaging";
import { MESSAGE_STYLES, findStyle, receiptStyleKey } from "@/server/crm/styles";
import { LINK_TLDS, SPACED_ENDINGS, STYLE_VARIABLES, receiptTextError, styleTextError } from "@/lib/crm/style-text";
import { STRUK_SENTENCES } from "./fixtures/struk-sentences";
import {
  RECEIPT_TOKEN_LENGTH,
  counterReceiptLink,
  newReceiptToken,
  receiptBaseUrl,
  statusPageLink,
  whatsAppReceiptsAvailable,
} from "@/server/receipts/links";

/*
 * WhatsApp receipts (#402, servana-design/pesan/teks-pesan.md section 3, approved in
 * servana-crm/review-teks-pesan-v58.md c): the texts, the variables they use and the links they carry.
 */

describe("receipt texts", () => {
  it("are the two approved styles, word for word, and transactional", () => {
    expect(findStyle(receiptStyleKey("santai"))).toMatchObject({
      purpose: "transactional",
      body: "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.",
    });
    expect(findStyle(receiptStyleKey("formal"))).toMatchObject({
      purpose: "transactional",
      body: "Terima kasih atas pesanan Anda di {{cabang}}. Struk pesanan {{no_pesanan}} sebesar {{total}} dapat dilihat di {{link}}. Terima kasih.",
    });
    // A style key the template table accepts (0079: three dot-separated parts).
    for (const style of MESSAGE_STYLES) expect(style.key).toMatch(/^[a-z_]{1,20}\.[a-z_]{1,30}\.[a-z_]{1,20}$/);
  });

  it("use no name, no promo and only known variables", () => {
    for (const key of [receiptStyleKey("santai"), receiptStyleKey("formal")]) {
      const style = findStyle(key)!;
      // The cashier often types only the number (teks-pesan.md: no {{nama}}).
      expect(style.body).not.toContain("{{nama}}");
      expect(style.body).not.toContain("{{hadiah}}");
      // No points balance in a receipt, in either text (PM ordering, #592).
      expect(`${style.subject ?? ""} ${style.body}`).not.toMatch(/poin|point|saldo/i);
      expect(() => validateTemplate({ name: style.label, channel: "whatsapp", purpose: style.purpose, subject: null, body: style.body })).not.toThrow();
    }
  });

  it("fill the order number, the total and the link", () => {
    expect(TEMPLATE_VARIABLES.map((v) => v.key)).toEqual(expect.arrayContaining(["link", "no_pesanan", "total"]));
    const body = renderTemplate(findStyle(receiptStyleKey("santai"))!.body, {
      cabang: "Nostro Cafe",
      no_pesanan: "A-012",
      total: "Rp40.000",
      link: "https://order.example.com/order/nostro-cafe/status/abc",
    });
    expect(body).toBe("Makasih sudah mampir ke Nostro Cafe! Struk pesanan A-012 (Rp40.000) bisa dilihat di https://order.example.com/order/nostro-cafe/status/abc ya.");
  });
});

describe("receipt links", () => {
  it("use ORDER_BASE_URL only, never a guessed address", () => {
    expect(receiptBaseUrl({ ORDER_BASE_URL: "https://order.example.com/" })).toBe("https://order.example.com");
    expect(receiptBaseUrl({ ORDER_BASE_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(receiptBaseUrl({})).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "  " })).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "ftp://order.example.com" })).toBeNull();
    expect(receiptBaseUrl({ ORDER_BASE_URL: "not a url" })).toBeNull();
  });

  it("point a web order at its status page and a Counter order at its token page", () => {
    const base = "https://order.example.com";
    expect(statusPageLink(base, "nostro-cafe", "0b9c2f8e-0000-4000-8000-000000000001")).toBe(
      "https://order.example.com/order/nostro-cafe/status/0b9c2f8e-0000-4000-8000-000000000001",
    );
    expect(counterReceiptLink(base, "nostro-cafe", "AbC_dEf-123")).toBe("https://order.example.com/order/nostro-cafe/struk/AbC_dEf-123");
  });

  it("make long random URL-safe tokens, not order numbers", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newReceiptToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(token).toMatch(new RegExp(`^[A-Za-z0-9_-]{${RECEIPT_TOKEN_LENGTH}}$`));
    expect(RECEIPT_TOKEN_LENGTH).toBeGreaterThanOrEqual(32);
  });

  it("are available only with a WhatsApp sender and a public address", () => {
    const live = { CRM_WHATSAPP_PROVIDER: "openwa", OPENWA_BASE_URL: "https://wa.example.com", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "s", ORDER_BASE_URL: "https://order.example.com" };
    expect(whatsAppReceiptsAvailable({ ...live, NODE_ENV: "production" })).toBe(true);
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "https://order.example.com", NODE_ENV: "production" })).toBe(false);
    expect(whatsAppReceiptsAvailable({ ...live, ORDER_BASE_URL: "", NODE_ENV: "production" })).toBe(false);
    // Development's fake sender counts, so the flow can be tried end to end.
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "http://localhost:3000", NODE_ENV: "development" })).toBe(true);
    expect(whatsAppReceiptsAvailable({ ORDER_BASE_URL: "http://localhost:3000", NODE_ENV: "development", CRM_MESSAGE_SENDER: "off" })).toBe(false);
  });
});

describe("the owner's struk text: no promo, no link (PM ordering on #592, P-3)", () => {
  const RECEIPT = STYLE_VARIABLES.receipt;
  const REFUSED = "Struk tidak boleh berisi promo atau link.";
  const ok = "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.";

  it("refuses a voucher variable or a link on save, on WhatsApp and in an email subject", () => {
    for (const extra of [
      "Pakai kode {{kode_voucher}} ya.",
      "Diskon {{nilai_voucher}} buat kamu.",
      "Berlaku sampai {{berlaku_sampai}}.",
      "Dapat {{hadiah}} nih.",
      "Kode {{voucher_baru}} juga.",
      "Pesan lagi di https://contoh.id ya.",
      "Lihat http://contoh.id ya.",
      "Mampir ke www.contoh.id ya.",
      "Chat kami di wa.me/6281234567890 ya.",
      "Chat kami di WA.ME/6281234567890 ya.",
    ]) {
      expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} ${extra}` }, RECEIPT, "receipt"), extra).toBe(REFUSED);
      expect(styleTextError({ channel: "email", subject: `Struk ${extra}`, body: ok }, RECEIPT, "receipt"), extra).toBe(REFUSED);
    }
  });

  it("accepts the default texts, a text with its own chips, and leaves promo texts free to carry both", () => {
    for (const key of [receiptStyleKey("santai"), receiptStyleKey("formal")]) {
      const style = findStyle(key)!;
      expect(styleTextError({ channel: "whatsapp", subject: null, body: style.body }, RECEIPT, "receipt")).toBeNull();
      expect(styleTextError({ channel: "email", subject: style.subject, body: style.body }, RECEIPT, "receipt")).toBeNull();
    }
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} Sampai jumpa lagi.` }, RECEIPT, "receipt")).toBeNull();
    // Words that only look like the rule's: "www" without a dot, "wa me", "http" without "://".
    expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} Kopi www enak, wa me senang, http itu protokol.` }, RECEIPT, "receipt")).toBeNull();
    // A promo may carry a voucher and a link: the rule is the struk's alone.
    expect(styleTextError({ channel: "whatsapp", subject: null, body: "Kak {{nama}}, pakai {{kode_voucher}} di https://contoh.id ya." }, STYLE_VARIABLES.promo, "promo")).toBeNull();
  });
});

describe("the struk's link check cannot be talked around (QA Q-1 on #592)", () => {
  const ok = "Makasih sudah mampir ke {{cabang}}! Struk pesanan {{no_pesanan}} ({{total}}) bisa dilihat di {{link}} ya.";
  const refused = (extra: string) => receiptTextError(null, `${ok} ${extra}`);

  it("refuses every way QA wrote a link: bare domains, spaced, split letters, zero-width and full-width", () => {
    for (const extra of [
      "Promo di bit.ly/promo10 ya.",
      "Cek bit.ly ya.",
      "Lihat contoh.example/promo ya.",
      "Mampir ke www .x ya.",
      "Buka https ://x ya.",
      "Buka h t t p s://x ya.",
      "Chat wa. me/6281234567890 ya.",
      "Mampir ke w\u200Bww.x ya.",
      "Mampir ke ｗｗｗ．x ya.",
      "Belanja di tokokopi.co.id ya.",
      "Belanja di kopi.my.id/menu ya.",
      "Lihat promo.shop ya.",
      "Kunjungi Kopi.COM ya.",
      "Lihat bit. ly/promo10 ya.",
      "Kirim ke promo@kopi.com ya.",
      // Hermes's probe B (review 5600712399).
      "Promo di bit.ly/promo-nostro ya.",
      "Follow instagram.com/nostrocafe ya.",
      "Gabung t.me/nostrocafe ya.",
      "Lihat nostro-cafe.id/promo ya.",
    ]) {
      expect(refused(extra), extra).toBe("Struk tidak boleh berisi promo atau link.");
    }
    // The subject is read the same way.
    expect(receiptTextError("Struk di bit.ly/x", ok)).toBe("Struk tidak boleh berisi promo atau link.");
  });

  it("leaves ordinary abbreviations, amounts and sentences alone", () => {
    for (const extra of [
      "Alamat Jl.Sudirman No.5.",
      "Total Rp40.000 sudah lunas.",
      "Transfer a.n. Kopi Senja.",
      "Kopi, teh, dll. tersedia.",
      "Kasir: Budi S.Kom.",
      "Terima kasih. Info lebih lanjut di kasir.",
      "Sampai jumpa. Online juga bisa pesan.",
      "Makasih ya. Me time dulu.",
      "Buka 08.00 s.d. 22.00 WIB.",
      "Promo akhir pekan untuk semua menu.",
    ]) {
      expect(refused(extra), extra).toBeNull();
    }
  });

  it("refuses any domain with a path, whatever its ending (QA V-1)", () => {
    for (const extra of [
      "Cek linktr.ee/nostrocafe ya.",
      "Lihat linkr.bio/nostro ya.",
      "Tonton youtu.be/abc123 ya.",
      "Buka rb.gy/x1y2 ya.",
      "Buka is.gd/abc ya.",
      "Buka bit.do/abc ya.",
      "Buka msha.ke/nostro ya.",
      "Buka linktr .ee / nostrocafe ya.",
      "Buka YOUTU.BE/abc ya.",
    ]) {
      expect(refused(extra), extra).toBe("Struk tidak boleh berisi promo atau link.");
    }
  });

  it("reads a dot written to slip past a filter as a dot (QA V-3)", () => {
    for (const extra of [
      "Mampir ke kopi[.]com ya.",
      "Mampir ke kopi(.)com ya.",
      "Mampir ke kopi [dot] com ya.",
      "Mampir ke kopi dot com ya.",
      "Mampir ke kopi titik com ya.",
      "Mampir ke kopi DOT com ya.",
      "Cek linktr[.]ee/nostrocafe ya.",
    ]) {
      expect(refused(extra), extra).toBe("Struk tidak boleh berisi promo atau link.");
    }
    // The words on their own stay words.
    for (const extra of ["Antar ke titik jemput ya.", "Dot kopi kami lucu.", "Titik kumpul di depan kasir."]) {
      expect(refused(extra), extra).toBeNull();
    }
  });

  it("reads a capitalised word after a full stop with no space as a sentence, a domain otherwise (QA V-4)", () => {
    for (const extra of ["Terima kasih.Info lebih lanjut di kasir.", "Sampai jumpa.Online juga bisa pesan.", "Makasih ya.Me time dulu."]) {
      expect(refused(extra), extra).toBeNull();
    }
    for (const extra of ["Mampir ke kopi.info ya.", "Mampir ke KOPI.COM ya.", "Mampir ke Kopi.Com ya.", "Mampir ke NostroCafe.Com ya."]) {
      expect(refused(extra), extra).toBe("Struk tidak boleh berisi promo atau link.");
    }
  });

  it("refuses a listed domain with a space around its dot, and a non-Latin ending (Hermes on ea307c5e)", () => {
    for (const extra of ["Cek linktr.ee ya.", "Tonton youtu.be ya.", "Buka rb.gy ya.", "Buka msha.ke ya.", "Lihat linkr.bio ya.", "Mampir ke kopi . com.", "Mampir ke Kopi.Id ya.", "Cek bit .ly ya.", "Cek bit. ly ya.", "Cek kopi. com.", "Cek kopi .COM.", "Mampir ke kopi.рф ya.", "Mampir ke кофе.рф ya.", "Mampir ke 咖啡.公司 ya."]) {
      expect(refused(extra), extra).toBe("Struk tidak boleh berisi promo atau link.");
    }
    // A hyphenated word, and sentences whose next word only looks like an ending.
    for (const extra of [
      "Harga sudah termasuk PB1.Co-working space di lantai 2.",
      "Kopi.Co-op kami buka pagi.",
      "Makasih. ga usah bawa struk kertas.",
      "Sampai jumpa. me time dulu.",
      "Terima kasih. info promo di kasir.",
      "Ukuran 250. ml per gelas.",
      "Mampir ke Kemang.Info promo di kasir.",
      "Lewat Kemang.Online juga bisa.",
    ]) {
      expect(refused(extra), extra).toBeNull();
    }
  });

  it("reads QA's and Hermes's last cases on #592: punycode, a line break, a dot spaced both sides, sentences that start with a short form", () => {
    const rows: [string, boolean][] = [
      // Links (QA S4 on dc3c95e3).
      ["Mampir ke kopi.xn--p1ai ya.", true],
      ["Mampir ke KOPI.XN--P1AI ya.", true],
      ["Cek bit.\nly", true],
      ["Cek bit.\nly ya.", true],
      ["Mampir ke kopi . id", true],
      ["Mampir ke kopi . id.", true],
      ["Mampir ke kopi . com/menu ya.", true],
      ["Cek kopi. com", true],
      ["Cek kopi. com.", true],
      ["Cek kopi. id, ya.", true],
      ["Cek kopi. net/menu ya.", true],
      ["Cek bit. ly ya.", true],
      // Sentences (Hermes on dc3c95e3).
      ["Terima kasih. cc bagian keuangan.", false],
      ["Terima kasih. tk pertiwi ya.", false],
      ["Sampai jumpa. com kami tutup jam 9.", false],
      ["Makasih. id pesanan ada di atas.", false],
      ["Makasih. co pemilik titip salam.", false],
      // Known edge, written in DECISIONS: a short form with a word after it is read as a sentence, with a
      // space after the dot, before it or both (PM-approved option 1; Hermes on #609, re-review).
      ["Cek kopi. com ya.", false],
      ["Mampir ke kopi . com ya.", false],
      ["Mampir ke kopi . id ya.", false],
      ["Cek kopi .COM ya.", false],
    ];
    for (const [extra, link] of rows) expect(refused(extra), extra).toBe(link ? "Struk tidak boleh berisi promo atau link." : null);
  });

  it("reads ordinary struk sentences as sentences, whatever spaces sit around their full stops (Hermes on #609)", () => {
    // Before this, a dot spaced on both sides read the whole LINK_TLDS list, so "Terima kasih . info
    // menu" was refused and a saved struk text fell back to the default at send. Every spaced rule now
    // reads the curated SPACED_ENDINGS only.
    for (const sentence of STRUK_SENTENCES) {
      expect(refused(sentence), sentence).toBeNull();
      expect(receiptTextError(null, sentence), sentence).toBeNull();
    }
    // The links the spaced rules were written for still read as links.
    for (const link of ["Mampir ke kopi . id", "Mampir ke kopi . com.", "Cek kopi .COM", "Cek bit .ly ya.", "Cek bit . ly", "Cek kopi .net/menu"]) {
      expect(refused(link), link).toBe("Struk tidak boleh berisi promo atau link.");
    }
  });

  describe("a generated table: every ending, every spacing, both cases, one line and several (Hermes on #609)", () => {
    const LINK = "Struk tidak boleh berisi promo atau link.";
    // Where the dot sits between the word before and the ending: written whole, a space before, after or
    // both, and a line break after the dot (alone, or after a spaced dot).
    const spacings = { none: ".", before: " .", after: ". ", both: " . ", breakAfter: ".\n", breakAfterSpaced: " .\n" } as const;
    type Spacing = keyof typeof spacings;
    const cases = { lower: (e: string) => e, upper: (e: string) => e.toUpperCase() } as const;
    type Row = { text: string; link: boolean; why: string };
    const tails = ["", ".", ", ya.", "/menu", " 1042", "\nlanjut"];

    /**
     * Whether a curated ending after `spacing` is a link in the sentence form ("Terima kasih<dot><ending>
     * pesanan Anda") and in the link forms. Written whole, or with a space after the dot only, any listed
     * ending is an address; a never-word is a link after a line break too. A short form is a sentence after a
     * space and a link where the clause ends. A space before the dot followed by a line break ends the
     * sentence, so only a path after it is read (known edge in DECISIONS).
     */
    const sentenceIsLink = (kind: string, spacing: Spacing) =>
      spacing === "none" ? true : spacing === "breakAfterSpaced" ? false : kind === "NEVER_WORDS";
    const linkFormIsLink = (spacing: Spacing, tail: string) => spacing !== "breakAfterSpaced" || tail.startsWith("/");

    const rows: Row[] = [];
    for (const [kind, endings] of Object.entries(SPACED_ENDINGS)) {
      for (const ending of endings) {
        for (const [spacing, dot] of Object.entries(spacings) as [Spacing, string][]) {
          for (const [casing, as] of Object.entries(cases)) {
            const e = as(ending);
            const at = `${kind} ${ending}, ${spacing}, ${casing}`;
            rows.push({ text: `Terima kasih${dot}${e} pesanan Anda ada di atas`, link: sentenceIsLink(kind, spacing), why: `sentence: ${at}` });
            for (const tail of tails) rows.push({ text: `Mampir ke kopi${dot}${e}${tail}`, link: linkFormIsLink(spacing, tail), why: `link ${JSON.stringify(tail)}: ${at}` });
          }
        }
      }
    }

    it("reads each curated row through every rule, on save and at send", () => {
      expect(rows).toHaveLength((SPACED_ENDINGS.NEVER_WORDS.length + SPACED_ENDINGS.SHORT_FORMS.length) * 6 * 2 * (1 + tails.length));
      for (const row of rows) {
        const expected = row.link ? LINK : null;
        // receiptTextError ORs every link rule in style-text.ts, so a sentence that passes passes all of them.
        expect(receiptTextError(null, row.text), row.why).toBe(expected);
        // After a struk's own words, where a saved text puts it, and through the editor's save check.
        expect(refused(row.text), row.why).toBe(expected);
        expect(styleTextError({ channel: "whatsapp", subject: null, body: `${ok} ${row.text}` }, STYLE_VARIABLES.receipt, "receipt"), row.why).toBe(expected);
      }
    });

    it("keeps a link's line break inside the rule it belongs to: only a never-word or a clause end is read across it", () => {
      // The multi-line probes from the review of 23960056 (5607208183), one per short form, in both cases.
      for (const ending of SPACED_ENDINGS.SHORT_FORMS) {
        for (const e of [ending, ending[0]!.toUpperCase() + ending.slice(1), ending.toUpperCase()]) {
          for (const dot of [" .\n", ".\n", " . \n"]) expect(refused(`Terima kasih${dot}${e} pesanan 123`), JSON.stringify(dot + e)).toBeNull();
        }
      }
      for (const ending of SPACED_ENDINGS.NEVER_WORDS) expect(refused(`Mampir ke kopi.\n${ending}`), ending).toBe(LINK);
    });

    it("reads every other listed ending as a sentence after a space, and as an address written whole", () => {
      const curated = new Set<string>([...SPACED_ENDINGS.NEVER_WORDS, ...SPACED_ENDINGS.SHORT_FORMS]);
      for (const ending of LINK_TLDS.filter((e) => !curated.has(e))) {
        for (const as of Object.values(cases)) {
          const e = as(ending);
          // "info", "menu", "shop" and the rest are struk words: a space next to the dot makes a sentence.
          for (const dot of [" .", ". ", " . ", " .\n", ".\n"]) expect(refused(`Terima kasih${dot}${e} pesanan Anda ada di atas`), `${dot}${e}`).toBeNull();
          // Written whole in lower case it is an address.
          if (as === cases.lower) expect(refused(`Mampir ke kopi.${e} ya.`), `kopi.${e}`).toBe(LINK);
        }
      }
    });
  });

  it("leaves addresses, amounts and abbreviations with a slash alone", () => {
    for (const extra of [
      "Alamat Jl.Sudirman/Gg.Mawar No.5/7.",
      "Alamat Jl. Melati / Gg. Mawar.",
      "Harga Rp40.000/porsi.",
      "No.12/A, PT Kopi Tbk./cabang.",
      "Kasir: Budi S.Kom/S.T.",
      "Buka 08.00 s.d./hingga 22.00.",
      "Kopi, teh, dll. dan/atau roti.",
      "Pesan 2 times/hari.",
      "Bayar a.n./atas nama Kopi Senja.",
    ]) {
      expect(refused(extra), extra).toBeNull();
    }
  });
});

describe("the struk's resolver (one for the relay and the cashier)", async () => {
  const { orderReceiptGate, receiptStep } = await import("@/server/receipts/state");
  const order = { isTest: false, status: "completed", paymentStatus: "paid", tableSessionId: null };

  it("gates the order the same way for both", () => {
    expect(orderReceiptGate(order, true)).toBe("due");
    expect(orderReceiptGate({ ...order, paymentStatus: "paid_by_partner" }, true)).toBe("due");
    expect(orderReceiptGate({ ...order, paymentStatus: "partially_refunded" }, true)).toBe("due");
    expect(orderReceiptGate({ ...order, isTest: true }, true)).toBe("test_order");
    expect(orderReceiptGate({ ...order, paymentStatus: "refunded" }, true)).toBe("refunded");
    expect(orderReceiptGate({ ...order, status: "refunded", paymentStatus: "partially_refunded" }, true)).toBe("refunded");
    for (const paymentStatus of ["unpaid", "pending", "pay_at_counter", "on_bill"]) expect(orderReceiptGate({ ...order, paymentStatus }, true)).toBe("not_paid");
    expect(orderReceiptGate({ ...order, status: "cancelled" }, true)).toBe("cancelled");
    expect(orderReceiptGate({ ...order, status: "expired" }, true)).toBe("expired");
    expect(orderReceiptGate({ ...order, status: "pending_payment" }, true)).toBe("not_paid");
    // Closed, paid or not: a cancelled or expired order that was never paid is not "setelah pesanan lunas" (Hermes on #592).
    for (const paymentStatus of ["unpaid", "pending", "pay_at_counter", "on_bill", "expired", "paid"]) {
      expect(orderReceiptGate({ ...order, status: "cancelled", paymentStatus }, true), paymentStatus).toBe("cancelled");
      expect(orderReceiptGate({ ...order, status: "expired", paymentStatus }, true), paymentStatus).toBe("expired");
    }
    expect(orderReceiptGate({ ...order, status: "cancelled", paymentStatus: "refunded" }, true)).toBe("refunded");
    expect(orderReceiptGate(order, false)).toBe("whatsapp_off");
    expect(orderReceiptGate({ ...order, tableSessionId: "t" }, true)).toBe("table_bill");
    // A refusal comes before WhatsApp's state, which comes before the bill.
    expect(orderReceiptGate({ ...order, paymentStatus: "unpaid", tableSessionId: "t" }, false)).toBe("not_paid");
    expect(orderReceiptGate({ ...order, tableSessionId: "t" }, false)).toBe("whatsapp_off");
  });

  it("never lets an existing message trap the cashier, and never lets the relay revive one", () => {
    const table: [string | undefined, string, string][] = [
      [undefined, "queue", "queue"],
      ["queued", "keep", "keep"],
      ["sent", "keep", "keep"],
      ["delivered", "keep", "keep"],
      ["read", "keep", "keep"],
      ["failed", "keep", "requeue"],
      ["suppressed", "keep", "replace"],
      ["holdout", "keep", "replace"],
    ];
    for (const [status, relay, cashier] of table) {
      const message = status ? { status } : undefined;
      expect(receiptStep(message, "relay"), String(status)).toBe(relay);
      expect(receiptStep(message, "cashier"), String(status)).toBe(cashier);
    }
  });
});

import { emptyWithoutVoucher } from "./fill-message";
import { PROMO_SUBJECT_BEFORE_AMOUNT, PROMO_SUBJECT_WHOLE_WORDS, PROMO_SUBJECT_WORDS } from "./promo-copy";

/**
 * Rules for a message text the owner edits in Studio › Kirim pesan › Isi pesan (#539, ADR-069 as
 * amended). Pure, so the editor refuses a text with the same words the server does.
 */

export type StyleTextChannel = "whatsapp" | "email";

/** The most characters a text may have: WhatsApp's template limit, kept for email too. */
export const STYLE_TEXT_MAX = 1024;
export const STYLE_SUBJECT_MAX = 150;

/** A variable the owner can insert, with the name the editor shows on its chip. */
export interface StyleVariable {
  key: string;
  label: string;
}

const NAMA = { key: "nama", label: "Nama tamu" };
const CABANG = { key: "cabang", label: "Nama pengirim" };

/** The chips per kind of message, in the order the editor shows them (pm-4). */
export const STYLE_VARIABLES = {
  promo: [NAMA, CABANG, { key: "hadiah", label: "Hadiah" }, { key: "kode_voucher", label: "Kode voucher" }, { key: "nilai_voucher", label: "Nilai voucher" }, { key: "berlaku_sampai", label: "Berlaku sampai" }],
  first_order: [NAMA, CABANG],
  points_expiring: [NAMA, CABANG, { key: "poin_hangus", label: "Poin hangus" }, { key: "berlaku_sampai", label: "Berlaku sampai" }, { key: "poin", label: "Saldo poin" }],
  tier_upgraded: [NAMA, CABANG, { key: "tier", label: "Level" }, { key: "poin", label: "Saldo poin" }],
  // The digital receipt (#402): no name, since the cashier often types only the number.
  receipt: [CABANG, { key: "no_pesanan", label: "Nomor pesanan / bill meja" }, { key: "total", label: "Total" }, { key: "link", label: "Link struk" }],
} as const satisfies Record<string, readonly StyleVariable[]>;

export type StyleVariableSet = keyof typeof STYLE_VARIABLES;

/** The chip set of a style key such as "promo.lapsed.santai", "auto.tier_upgraded.formal" or "receipt.order.santai". */
export function styleVariableSet(key: string): StyleVariableSet {
  const [group, kind] = key.split(".");
  if (group === "auto" && (kind === "first_order" || kind === "points_expiring" || kind === "tier_upgraded")) return kind;
  if (group === "receipt") return "receipt";
  return "promo";
}

const ANY_PLACEHOLDER = /\{\{([^{}]*)\}\}/g;

/** Every {{…}} in the text, as written, in order of first use. */
export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(ANY_PLACEHOLDER)].map((m) => m[1]!.trim()))];
}

export interface StyleTextInput {
  channel: StyleTextChannel;
  subject: string | null;
  body: string;
}

/** Voucher variables: the named ones, and any other with "voucher" in its name. */
const VOUCHER_KEYS = new Set(["kode_voucher", "nilai_voucher", "berlaku_sampai", "hadiah"]);
export const RECEIPT_TEXT_REFUSED = "Struk tidak boleh berisi promo atau link.";

/** An amount of money or a percent at the start of a text: "20%", "10rb", "50 ribu", "1 juta", "25k", "Rp 10.000", "rp10.000". */
const AMOUNT_START = /^(?:rp\.?\s?\d|\d{1,3}(?:\.\d{3})+(?!\d)|\d[\d.,]*\s?(?:%|rb|ribu|juta|k)(?![\p{L}\p{N}]))/u;

/** One linking word that may stand between "potongan" and its amount: "Potongan untuk 20%". */
const AMOUNT_LINK = /^(?:untuk|sebesar|hingga|sampai)(?![\p{L}\p{N}])[^\p{L}\p{N}]*/u;

/** Where each place `word` stands as a whole word in `text` is, and what follows it. */
function wordsFollowedBy(text: string, word: string): { at: number; rest: string }[] {
  const after: { at: number; rest: string }[] = [];
  const letter = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (!letter(text[at - 1]) && !letter(text[at + word.length])) after.push({ at, rest: text.slice(at + word.length) });
  }
  return after;
}

/**
 * The words that break the rule of 20 Oct (PM CRM: an email promo's subject names no reward; spam filters
 * read it, and the reward belongs in the text), in the order the subject has them; empty when the subject
 * keeps it. A word is the rule's own, in any case and inside a longer word ("Diskonnya" gives "diskon"),
 * or a variable that writes the reward or voucher in ("{{hadiah}}"). Each is named once, so the owner
 * changes them in one go (PM CRM, 29 Oct).
 */
export function promoSubjectWords(subject: string | null): string[] {
  const text = (subject ?? "").normalize("NFKC").replace(INVISIBLE, "");
  // A variable is one hit of its own, so its name ("kode_voucher") is not read again as words.
  const wordsOf = (t: string) => t.replace(ANY_PLACEHOLDER, " ").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Split into words first and joined by one space, so "potongan-harga" and "potongan,  harga" read as
  // "potongan harga" (Hermes on #675); a word is letters and digits.
  const words = wordsOf(text);
  const joined = words.join(" ");
  // Each hit has its place in `joined`; the words come out earliest first (#676), a tie keeping the order variable, word, whole word.
  const starts = words.map((_, i) => words.slice(0, i).join(" ").length + (i ? 1 : 0));
  const hits: { word: string; at: number }[] = [];
  for (const m of text.matchAll(ANY_PLACEHOLDER)) {
    const key = m[1]!.trim();
    if (VOUCHER_KEYS.has(key) || key.includes("voucher")) hits.push({ word: `{{${key}}}`, at: starts[wordsOf(text.slice(0, m.index)).length] ?? joined.length });
  }
  for (const word of PROMO_SUBJECT_WORDS) if (joined.includes(word)) hits.push({ word, at: joined.indexOf(word) });
  for (const word of PROMO_SUBJECT_WHOLE_WORDS) if (words.includes(word)) hits.push({ word, at: starts[words.indexOf(word)]! });
  // "Potongan 20%", "Potongan Rp 10.000" or "potongan 10rb" names the reward; "Potongan ayam kampung" and
  // "Potongan 10 potong ayam" do not: a number counts only with a unit of money or percent, or written
  // with thousands dots ("Potongan 10.000"). One linking word may stand before the amount
  // ("Potongan untuk 20%", "potongan hingga 50rb"; Hermes on #675).
  const spaced = text.replace(ANY_PLACEHOLDER, " ").toLowerCase().replace(/\s+/g, " ");
  for (const word of PROMO_SUBJECT_BEFORE_AMOUNT) {
    // The first place that is followed by an amount; its position is counted in words, as every other hit's.
    const found = wordsFollowedBy(spaced, word).find(({ rest }) => {
      const start = rest.replace(/^[^\p{L}\p{N}]+/u, "");
      return AMOUNT_START.test(start) || AMOUNT_START.test(start.replace(AMOUNT_LINK, ""));
    });
    if (found) hits.push({ word, at: starts[wordsOf(spaced.slice(0, found.at)).length] ?? joined.length });
  }
  return [...new Set(hits.sort((x, y) => x.at - y.at).map((h) => h.word))];
}

/** The first word `promoSubjectWords` names, or null when the subject keeps the rule. */
export function promoSubjectWord(subject: string | null): string | null {
  return promoSubjectWords(subject)[0] ?? null;
}

/** What the owner reads when a subject names words: every one, so the fix is one go (PM CRM, 29 Oct). "'a'", "'a' dan 'b'", "'a', 'b', dan 'c'". */
export function promoSubjectRefusal(words: string | readonly string[]): string {
  return `Subjek menyebut ${quotedWords(words)}. Ganti ${wordNoun(words)} itu.`;
}

/** "kata" for one word, "kata-kata" for more: the noun every "Ganti ... itu" line uses. */
export const wordNoun = (words: string | readonly string[]) => ([words].flat().length > 1 ? "kata-kata" : "kata");

/** The words as the owner reads them: 'a', 'a' dan 'b', 'a', 'b', dan 'c'. */
export function quotedWords(words: string | readonly string[]): string {
  const quoted = [words].flat().map((w) => `'${w}'`);
  return quoted.length < 3 ? quoted.join(" dan ") : `${quoted.slice(0, -1).join(", ")}, dan ${quoted.at(-1)}`;
}

/** Why an email promo's subject breaks the rule of 20 Oct, in the owner's words, or null when it keeps it. Checked when the owner saves a text and again on the subject as it is sent. */
export function promoSubjectError(subject: string | null): string | null {
  const words = promoSubjectWords(subject);
  return words.length === 0 ? null : promoSubjectRefusal(words);
}

/** An email promo's subject when its own names the reward and the sender's name does too (PM CRM, 20 Oct). */
export const NEUTRAL_PROMO_SUBJECT = "Kabar terbaru untuk Anda";

/** Starts what `subject_replaced_from` holds when the sender's name, not the subject, carried the word. */
const SENDER_MARK = "pengirim: ";

/**
 * The subject an email promo goes out with (#676), one rule for the send and the screen's preview: the
 * subject as it is, or "Kabar dari <sender>" when it names a reward, or the plain one when the sender's
 * name does too. `word` is what was named, null when the subject goes out as written; `bySender` is
 * true when the word is in the sender's name and the subject itself is clean. `from` is what the row
 * keeps (`subject_replaced_from`): the subject as queued, or the sender's name behind a mark.
 */
export function outgoingPromoSubject(
  subject: string | null,
  senderName: string,
): { subject: string | null; word: string | null; words: string[]; bySender: boolean; from: string | null } {
  const all = promoSubjectWords(subject);
  const word = all[0] ?? null;
  if (word === null) return { subject, word, words: [], bySender: false, from: null };
  const named = `Kabar dari ${senderName}`;
  // The sender's name is taken out first: a word only the name carries is the sender's to change, not the subject's.
  const rest = senderName ? subject!.split(senderName).join(" ") : subject;
  const own = promoSubjectWords(rest);
  const bySender = own.length === 0;
  return {
    subject: promoSubjectWord(named) === null ? named : NEUTRAL_PROMO_SUBJECT,
    word: own[0] ?? word,
    // Every word the owner must change in the subject, or the sender name's when the subject is clean.
    words: bySender ? promoSubjectWords(senderName) : own,
    bySender,
    from: bySender ? `${SENDER_MARK}${senderName}` : subject,
  };
}

/** The word a stored `subject_replaced_from` named, and whether it was the sender's name (#676). */
export function replacedSubjectReason(stored: string, senderName = ""): { word: string; words: string[]; bySender: boolean } | null {
  const bySender = stored.startsWith(SENDER_MARK);
  // Read again from the stored text, so a row that kept one word reads all its words, with no migration;
  // the sender's name is taken out, as when it went out, so a word only the name carries is not the subject's.
  const subject = bySender ? stored.slice(SENDER_MARK.length) : senderName ? stored.split(senderName).join(" ") : stored;
  const words = promoSubjectWords(subject);
  return words.length === 0 ? null : { word: words[0]!, words, bySender };
}

/** Endings of a web address a guest could type or tap. Matched as a whole label, any case. */
export const LINK_TLDS = [
  "com", "id", "net", "org", "io", "ly", "me", "link", "xyz", "app", "site", "shop", "store", "info", "biz",
  "gl", "cc", "to", "co", "ai", "page", "online", "example", "tv", "us", "uk", "sg", "my", "asia", "club",
  "top", "dev", "live", "tk", "ml", "ga", "cf", "gq", "website", "web", "space", "fun", "click",
  "shopping", "promo", "sale", "deals", "menu", "cafe", "coffee", "restaurant", "pizza", "delivery",
  // Short-link and country endings seen on promos (QA W-3): linktr.ee, youtu.be, rb.gy, bit.do, msha.ke, linkr.bio.
  "ee", "be", "gy", "gd", "do", "ke", "bio", "gg", "la", "li", "ws", "im", "sh", "so", "ms", "pw", "ph", "vn",
  "th", "au", "nz", "ca", "de", "fr", "nl", "jp", "kr", "cn", "hk", "tw", "ru",
];
/**
 * Endings that are also ordinary words. Capitalised right after a dot ("kasih.Info", "Kemang.Info
 * promo"), they are read as a sentence missing its space (QA V-4, W-4). Other endings written that way
 * ("Kopi.Com", "NostroCafe.Id") are still links.
 */
const WORD_ENDINGS = new Set([
  "me", "link", "app", "site", "shop", "store", "info", "page", "online", "example", "club", "top", "dev", "live", "web",
  "website", "space", "fun", "click", "shopping", "promo", "sale", "deals", "menu", "cafe", "coffee", "restaurant", "pizza",
  "delivery", "bio", "do", "so", "be", "la", "to", "my", "us",
]);
const TLD = LINK_TLDS.join("|");
const NOT_AFTER = "(?<![\\p{L}\\p{N}])";
const LABELS = "[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)*";
/** Where an ending stops: not before a letter, digit or hyphen, so "PB1.Co-working" is a word (Hermes on ea307c5e). */
const ENDS = "(?![\\p{L}\\p{N}-])";
/** A domain from the list, written as word.tld, with more labels or a path or not; not after a letter or digit. */
const LISTED_DOMAIN = new RegExp(`${NOT_AFTER}(${LABELS})\\.(${TLD})${ENDS}`, "giu");
/**
 * The endings a struk reads as a link when a space stands next to the dot: the one curated set every
 * spaced rule below draws from (Hermes on #609). A space around a dot is how a sentence is typed ("Terima
 * kasih . info menu ada di papan" on a phone keyboard), so the long `LINK_TLDS` list, full of struk words
 * (info, menu, promo, cafe, shop, top, web, live, sale, app, my, to), applies only to an address written
 * whole ("kopi.info"). This set holds only endings that are no word a struk uses:
 * - `NEVER_WORDS` are never a word in Indonesian or English;
 * - `SHORT_FORMS` are web endings a sentence can still start with as a short form ("cc bagian keuangan",
 *   "tk pertiwi", "com kami", "id pesanan", "co pemilik").
 */
export const SPACED_ENDINGS = {
  NEVER_WORDS: ["ly", "io", "gl", "gd", "xyz", "cf", "gq"],
  SHORT_FORMS: ["com", "net", "org", "co", "cc", "tk", "id"],
} as const;
const NEVER_WORDS = SPACED_ENDINGS.NEVER_WORDS.join("|");
const SHORT_FORMS = SPACED_ENDINGS.SHORT_FORMS.join("|");
/** Where a short form stands as an ending, not a word: the text, the line or the clause ends, or a digit or "/" follows. */
const CLAUSE_ENDS = "(?=[ \\t]*(?:$|[\\r\\n,.;:!?)/\\d]))";
/** One reading of an ending after a spaced dot, for every spaced rule: a never-word anywhere, a short form only where its clause ends. */
const SPACED_ENDING = `(?:(?:${NEVER_WORDS})${ENDS}|(?:${SHORT_FORMS})${CLAUSE_ENDS})`;
/**
 * A domain written with a space or a line break after its dot only ("bit. ly", "kopi. com"). Any case,
 * as `SPACE_BEFORE_DOT`: "kopi. COM" is a link, and "Terima kasih. ID pesanan" a sentence. "Cek kopi. com
 * ya." reads as a sentence (known edge, PM-approved option 1).
 */
const SPACED_DOMAIN = new RegExp(`${NOT_AFTER}[\\p{L}\\p{N}-]+\\.\\s+${SPACED_ENDING}`, "iu");
/**
 * A space before the dot, with or without one after it ("kopi . id", "kopi .COM", "bit .ly"), read the same
 * way (Hermes on #609, re-review): "Terima kasih . id pesanan" and "Terima kasih . ID pesanan" are
 * sentences, "kopi . id" and "kopi .net/menu" links. Endings outside the set ("Terima kasih . info menu")
 * are never read here. Spaces and tabs only, never a line break: a body is written in lines, and a line that
 * ends on a spaced full stop before a line starting "ID pesanan" or "Com kami" is a sentence (Hermes on #609,
 * 5607208183). `SPACED_DOMAIN` keeps `\s` on purpose, since "bit." then "ly" on the next line is a link.
 */
const SPACE_BEFORE_DOT = new RegExp(`${NOT_AFTER}[\\p{L}\\p{N}-]+[ \\t]+\\.[ \\t]*${SPACED_ENDING}`, "iu");
/** A punycode ending ("kopi.xn--p1ai"): the ASCII form of a non-Latin one, never a word. */
const PUNYCODE_DOMAIN = new RegExp(`${NOT_AFTER}${LABELS}\\.xn--[a-z0-9-]+`, "iu");
/** A domain whose ending is in a non-Latin script ("kopi.рф", "咖啡.公司"); a struk is written in Latin letters. */
const NON_LATIN_DOMAIN = new RegExp(`${NOT_AFTER}${LABELS}\\.(?:(?!\\p{Script=Latin})\\p{L}){2,}${ENDS}`, "u");
/** The same, only with a path after it, for text whose spaces around dots were closed. */
const LISTED_DOMAIN_PATH = new RegExp(`${NOT_AFTER}${LABELS}\\.(?:${TLD})/`, "iu");
/**
 * Any domain with a path (QA V-1 on #592): linktr.ee/x, youtu.be/x, rb.gy/x. The ending is any two or
 * more letters written in lowercase, or in capitals up to four; a capitalised word is a name, so an
 * address such as "Jl.Sudirman/Gg.Mawar" stays an address.
 */
const ANY_DOMAIN_PATH = new RegExp(`${NOT_AFTER}${LABELS}\\.(?:\\p{Ll}{2,}|\\p{Lu}{2,4})/`, "u");
const LINK_START = /https?:\/\/|www\.|wa\.me/i;
/** Zero-width and other invisible format characters. */
const INVISIBLE = /[\p{Cf}\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]/gu;
/** A dot written so a filter misses it (QA V-3): kopi[.]com, kopi(.)com, kopi [dot] com, kopi dot com, kopi titik com. */
const WRITTEN_DOT = /\s*[[({<]\s*(?:\.|dot|titik)\s*[\])}>]\s*|(?<=\p{L})\s+(?:dot|titik)\s+(?=\p{L})/giu;

/**
 * A domain from the list with no path, read as a link unless it is a sentence missing the space after
 * its full stop (QA V-4, W-4): a capitalised ending that is a word ("kasih.Info", "Kemang.Info"), or any
 * capitalised ending after a lowercase word, is a sentence. "kopi.com", "KOPI.COM", "Kopi.COM" and
 * "Kopi.Com" are links.
 */
function hasListedDomain(text: string): boolean {
  for (const m of text.matchAll(LISTED_DOMAIN)) {
    const [, front, ending] = m;
    const capitalised = /^\p{Lu}\p{Ll}+$/u.test(ending);
    const sentence = capitalised && (WORD_ENDINGS.has(ending.toLowerCase()) || /^\p{Ll}+$/u.test(front.split(".").pop()!));
    if (!sentence) return true;
  }
  return false;
}

/**
 * Whether the text carries a link, however it is written (QA Q-1, V-1, V-3 on #592): full-width or
 * zero-width characters, a dot written as [.] or "dot" or "titik", spaces around ".", ":" and "/", or
 * letters spaced out ("h t t p s"). Four readings:
 * - `tight`, after NFKC, dropping invisible characters and reading written dots as ".";
 * - `near` also closes spaces around "/" and ":". It catches a domain written whole from `LINK_TLDS`
 *   ("bit.ly", "kopi.com", "kopi.info"), and, from the curated `SPACED_ENDINGS` only, one with a space
 *   or line break after its dot ("bit. ly", "kopi. com" at the end) or a space before it ("kopi . id",
 *   "bit .ly"). A space after a full stop is otherwise kept, so "dll. dan/atau" and "Terima kasih . info
 *   menu" stay sentences;
 * - `closed` also closes spaces before "." for what is never a word: a non-Latin or punycode ending
 *   ("kopi.рф", "kopi.xn--p1ai") and any domain with a path ("linktr .ee/x");
 * - `compact` closes every space around ".", ":" and "/" and joins spaced-out letters. It catches
 *   "https ://", "www .x", "wa. me", and a listed domain with a path ("bit. ly/x"). A bare word after
 *   a full stop is not read as a domain there, so "Terima kasih. Info …" stays a sentence.
 */
export function hasWrittenLink(text: string): boolean {
  const tight = text.normalize("NFKC").replace(INVISIBLE, "").replace(ANY_PLACEHOLDER, " ").replace(WRITTEN_DOT, ".");
  const near = tight.replace(/\s*([:/])\s*/g, "$1");
  const closed = near.replace(/\s+\./g, ".");
  const compact = tight
    .replace(/(?<![\p{L}\p{N}])(?:\p{L}[ \t]+){2,}\p{L}(?![\p{L}\p{N}])/gu, (m) => m.replace(/[ \t]+/g, ""))
    .replace(/\s*([.:/])\s*/g, "$1");
  return (
    LINK_START.test(compact) ||
    hasListedDomain(near) ||
    SPACED_DOMAIN.test(near) ||
    SPACE_BEFORE_DOT.test(near) ||
    PUNYCODE_DOMAIN.test(closed) ||
    NON_LATIN_DOMAIN.test(closed) ||
    ANY_DOMAIN_PATH.test(closed) ||
    LISTED_DOMAIN_PATH.test(compact)
  );
}

/**
 * Why a struk text carries what a struk may not: a voucher variable or a written link (PM ordering on
 * #592, P-3). Null when it is clean. Checked on save and again when a struk is sent. Promo words with
 * neither may be saved (PM, Q-4); Studio asks for none on the struk's card.
 */
export function receiptTextError(subject: string | null, body: string): string | null {
  const text = `${subject ?? ""} ${body}`;
  const voucher = placeholders(text).some((key) => VOUCHER_KEYS.has(key) || key.includes("voucher"));
  return voucher || hasWrittenLink(text) ? RECEIPT_TEXT_REFUSED : null;
}

/**
 * Why this text cannot be saved, in the words the editor shows, or null when it can. Only what would
 * break the message is refused (canvas v61, OpenWA only): a variable the style does not know, a broken
 * {{ }}, an empty text, more than 1,024 characters, and an email without a subject. A text may end with
 * a variable or a link; the defaults start and end with words as a writing style, not a rule.
 */
export function styleTextError(input: StyleTextInput, variables: readonly StyleVariable[], kind?: StyleVariableSet): string | null {
  const body = input.body.trim();
  // The struk's own rule first, so a voucher variable reads as what it is, not as an unknown chip. The
  // kind comes from the style key (`styleVariableSet`), not from which list was passed (review of #592).
  if (kind === "receipt") {
    const refused = receiptTextError(input.channel === "email" ? input.subject : null, body);
    if (refused) return refused;
  }
  const known = new Set(variables.map((v) => v.key));
  const texts = input.channel === "email" ? `${input.subject ?? ""} ${body}` : body;
  const unknown = placeholders(texts).find((key) => !known.has(key));
  if (unknown !== undefined) {
    const example = variables.find((v) => v.key === "berlaku_sampai") ?? variables[0]!;
    return `"${unknown.replace(/_/g, " ") || "{{ }}"}" tidak dikenal. Pakai tombol di bawah, misalnya "${example.label}".`;
  }
  if (/\{\{|\}\}/.test(texts.replace(ANY_PLACEHOLDER, ""))) return "Ada kurung kurawal yang tidak lengkap. Pakai tombol di bawah untuk menyisipkan data.";
  if (!body) return "Isi pesan belum diisi.";
  if (emptyWithoutVoucher(body)) return "Tambahkan kata selain kode, nilai, dan tanggal voucher: promo tanpa voucher dikirim tanpa ketiganya.";
  if (body.length > STYLE_TEXT_MAX) return `Isi pesan maksimal ${STYLE_TEXT_MAX.toLocaleString("id-ID")} huruf.`;
  if (input.channel === "email") {
    const subject = input.subject?.trim() ?? "";
    if (!subject) return "Email perlu subjek.";
    if (subject.length > STYLE_SUBJECT_MAX) return `Subjek maksimal ${STYLE_SUBJECT_MAX} huruf.`;
    if (kind === "promo") return promoSubjectError(subject);
  }
  return null;
}

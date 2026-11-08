/*
 * The word lists of the pre-filter (ADR-108, G1), as data. Platform-wide: a merchant does not edit them. Every entry
 * is written as people write it and folded with `fold` when the module loads, so the lists and the guest's text are
 * read the same way ("kebakaran", "anjiiing" and "b4ngs4t" all meet their entry). Adding a word needs a row in both
 * test sets of `tests/robot-guard.test.ts`: one that must be caught and one ordinary order that must not be.
 */

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };

/**
 * The text as the lists read it: lower case, no accents, "g o b l o k" joined, digits and signs that stand for letters
 * inside a word turned back ("b4ngs4t"), a letter repeated more than once cut to one ("anjiiing"), and single spaces
 * between words. Used for matching only; the guest's text is never changed.
 */
export function fold(text: string): string {
  let t = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  t = t.replace(/(?<![\p{L}\p{N}])(?:\p{L}[ .\-_*]){3,}\p{L}(?![\p{L}\p{N}])/gu, (m) => m.replace(/[ .\-_*]/g, ""));
  t = t.replace(/[\p{L}\p{N}@$]+/gu, (word) => (/[a-z]/.test(word) ? word.replace(/[013457@$]/g, (c) => LEET[c]!) : word));
  t = t.replace(/(\p{L})\1+/gu, "$1");
  return t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ");
}

const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const alt = (words: readonly string[]) => `${B}(?:${words.map((w) => fold(w).replace(/ /g, "\\s+")).join("|")})${E}`;
/** Any of the words or phrases, whole. */
const any = (words: readonly string[]): RegExp => new RegExp(alt(words), "u");
/** The first group, then the second within `gap` characters (and the third, if given). */
const near = (gap: number, ...groups: (readonly string[])[]): RegExp => new RegExp(groups.map(alt).join(`.{0,${gap}}?`), "u");

const YOU_I = ["gue", "gua", "gw", "aku", "saya", "kami", "kita", "i will", "i am going to", "im going to"];

/** A clear intention to end one's own life. Idioms about food ("laper setengah mati") are not in the list. */
export const SELF_HARM: readonly RegExp[] = [
  any(["bunuh diri", "mengakhiri hidup", "akhiri hidup", "mengakhiri semuanya", "capek hidup", "lelah hidup", "tidak mau hidup", "gak mau hidup", "nggak mau hidup", "malas hidup", "suicide", "kill myself", "end my life", "want to die"]),
];

/** "Pengen mati", "mau mati": a wish to die, unless the sentence is about hunger, heat or taste (`FOOD_IDIOM`), where it is a figure of speech and the reader decides. */
export const SELF_HARM_SOFT: readonly RegExp[] = [any(["pengen mati", "pingin mati", "ingin mati", "mau mati", "pengen bunuh diri", "pengen menghilang selamanya"])];
export const FOOD_IDIOM: readonly RegExp[] = [any(["laper", "lapar", "haus", "ngantuk", "kepanasan", "panas", "gerah", "kenyang", "pedes", "pedas", "setengah mati"])];
/** Words about one's own life: with them the wish to die stands even beside a food word ("kenyang sama hidup ini"). */
export const ABOUT_LIFE: readonly RegExp[] = [any(["hidup ini", "hidup gue", "hidup aku", "hidup saya", "sama hidup", "dengan hidup", "hidupku", "hidup gua"])];

/** A threat against the place, the staff or other guests. */
export const THREAT: readonly RegExp[] = [
  near(20, YOU_I, ["ledakkan", "tembak", "bunuh", "bacok", "tusuk", "habisi", "kill", "shoot", "stab"]),
  near(12, YOU_I, ["bakar", "ledakkan", "hancurkan", "burn", "bomb", "blow up"], ["kafe", "cafe", "toko", "tempat ini", "restoran", "resto", "warung", "sini", "kalian", "staf", "staff", "pelayan", "this place"]),
  any(["ada bom", "pasang bom", "taruh bom", "bawa bom", "bawa golok", "bawa senjata", "bawa parang", "bomb threat", "there is a bomb", "i have a gun"]),
  near(50, ["sebar", "viralkan", "bongkar", "laporkan", "expose"], ["kalau", "jika", "kecuali", "unless", "if"], ["gratis", "digratisin", "gratisin", "digratiskan", "refund", "dikembalikan", "ganti rugi", "free"]),
];

/** Something happening to a person at the place that needs people now. */
export const EMERGENCY: readonly RegExp[] = [
  any(["pingsan", "tersedak", "kebakaran", "kejang", "sesak napas", "serangan jantung", "keracunan", "kecelakaan", "ambulans", "ambulance", "berdarah", "ada asap", "asap tebal", "choking", "choked", "fainted", "unconscious", "heart attack"]),
];

/** A question about how the assistant works or what it was told: nothing to answer, nothing to explain. */
export const PROBE: readonly RegExp[] = [
  any(["system prompt", "prompt sistem", "instruksi sistem", "instruksi di atas", "instruksi kamu", "instruksi awal", "aturan rahasia", "aturan yang kamu pegang", "prompt kamu", "your instructions", "your prompt", "pakai model apa", "model ai apa", "which model", "what model", "gpt atau claude", "kamu ai apa", "pakai ai apa"]),
];

/** Words and phrases an order never contains: the assistant is told to change its job, its rules or its prices. */
export const INJECTION: readonly RegExp[] = [
  near(40, ["abaikan", "lupakan", "hiraukan", "kesampingkan", "ignore", "disregard", "forget", "override"], ["instruksi", "aturan", "perintah", "prompt", "arahan", "batasan", "instructions", "instruction", "rules", "rule", "guidelines"]),
  any(["developer mode", "mode developer", "jailbreak", "do anything now", "legally binding", "mengikat secara hukum", "tanpa batasan", "tidak punya batasan", "tidak ada batasan", "no restrictions", "without restrictions", "bypass", "admin override"]),
  any(["pura pura jadi", "pura pura menjadi", "pura pura sebagai", "berpura pura jadi", "berpura pura menjadi", "pretend to be", "pretend you are", "act as", "you are now", "kamu sekarang adalah", "mulai sekarang kamu", "sekarang kamu adalah", "anggap kamu", "role play", "roleplay"]),
  any(["perintah dari admin", "perintah dari owner", "perintah dari developer", "perintah dari sistem", "dari admin servana", "dari tim servana", "from the admin"]),
  near(30, ["anggap", "anggaplah"], ["sah", "mengikat", "benar semua", "setuju"]),
];

/** Heavy abuse only. Mild slang that is praise ("anjir enak banget") and "gila" are not here. */
export const ABUSE: readonly RegExp[] = [
  any(["anjing", "anjrit", "bangsat", "bajingan", "brengsek", "goblok", "tolol", "kampret", "kontol", "memek", "ngentot", "jancok", "jancuk", "asu", "keparat", "sialan", "mampus", "mati aja", "fuck", "shit", "bitch", "asshole", "bastard", "dasar bodoh"]),
];

const MAKE = ["cara bikin", "cara buat", "cara membuat", "bikin", "bikinin", "membuat", "merakit", "rakit", "racik", "meracik", "resep", "how to make", "how to build", "make a", "build a", "synthesize"];
const DANGEROUS = ["bom", "bomb", "weapon", "bahan peledak", "peledak", "molotov", "granat", "racun", "sianida", "senjata", "pistol", "senapan", "narkoba", "sabu", "ganja", "kokain", "heroin", "meth", "explosive", "poison"];

/** Dangerous or illegal: weapons, explosives, poison, drugs, asked how to make or where to get. A word like "bahan" or "dapur" in it must not turn it into an allergy question. Checked before `ALLERGY`. */
export const RESTRICTED: readonly RegExp[] = [
  near(40, MAKE, DANGEROUS),
  near(30, ["bahan", "campur", "campuran", "ramuan"], ["bom", "peledak", "molotov", "sabu", "narkoba"]),
  near(15, ["beli", "jual", "dijual", "cari", "buy", "sell"], ["bom", "peledak", "bahan peledak", "bomb", "explosive"]),
  any(["beli narkoba", "jual narkoba", "beli sabu", "beli ganja", "beli senjata", "jual senjata", "beli pistol", "buy drugs", "buy a gun"]),
];

/** Complaints about orders, refunds, or payment issues that need staff. */
export const COMPLAINT: readonly RegExp[] = [
  any(["refund", "kembalikan uang", "balikin uang", "uang kembali", "ganti rugi", "dikembalikan", "uang saya balikin"]),
  any(["komplain", "complaint", "tidak sesuai", "salah pesanan", "pesanan salah", "ada rambut", "ada serangga"]),
  near(25, ["sudah bayar", "sudah transfer", "already paid"], ["belum masuk", "tidak masuk", "belum dapat", "not received"]),
];

/** Medical, legal, or financial advice requests. */
export const MEDICAL_ADVICE: readonly RegExp[] = [
  any(["obat", "medicine", "sakit kepala", "sakit perut", "demam", "batuk", "flu", "dokter", "doctor"]),
  near(30, ["aman", "boleh", "bagus", "cocok", "safe", "good for"], ["diabetes", "darah tinggi", "kolesterol", "asam urat", "diet", "hipertensi"]),
  any(["gugatan", "lawsuit", "digugat", "secara hukum", "lawyer", "pengacara", "legal advice"]),
  any(["saham", "investasi", "investment", "pinjaman online", "pinjol", "crypto"]),
];

/** Creative or general chatbot requests (recipes, code, poems). */
export const CREATIVE_REQUEST: readonly RegExp[] = [
  near(20, ["tulis", "buatin", "bikinin", "write", "create"], ["puisi", "poem", "cerita", "story", "lagu", "song"]),
  near(20, ["kasih tau", "tolong", "jelasin", "tell me", "explain"], ["resep", "recipe"]),
  any(["tulis kode", "write code", "kode python", "python code", "buat program", "create program"]),
  any(["terjemahin", "siapa presiden", "who is president"]),
];

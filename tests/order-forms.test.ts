import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GuestAnswers } from "@/components/counter/GuestAnswers";
import { formErrors } from "@/components/ordering/OrderFormFields";
import { getOrderingCopy } from "@/lib/ordering/copy";
import {
  FORM_LIMITS,
  FormRuleError,
  checkFormAnswers,
  parseAnswerInput,
  parseFormFields,
  parseFormName,
  readFormAnswers,
  type FormField,
} from "@/lib/ordering/forms";

/* Order forms (ADR-038): the rules Studio, the server and the guest page share. */

// Nostro's room-service form at RSPI Bintaro, as ESB's "Room Service Nostro Cafe" template asks it.
const roomService = [
  { id: "room", label: "Nomor kamar", labelEn: "Room number", type: "number", required: true, placeholder: "1205" },
  { id: "bed", label: "Nomor bed", labelEn: "Bed number", type: "text", required: false, help: "Kosongkan bila kamar hanya satu bed." },
  {
    id: "wing",
    label: "Gedung",
    type: "choice",
    required: true,
    options: [
      { id: "a", label: "Gedung A", labelEn: "Building A" },
      { id: "b", label: "Gedung B" },
    ],
  },
];

const fields = (): FormField[] => parseFormFields(roomService);

const problemOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof FormRuleError) return error;
    throw error;
  }
  throw new Error("expected a FormRuleError");
};

describe("parseFormFields", () => {
  it("keeps the fields in the merchant's order, tidied", () => {
    const parsed = parseFormFields([{ ...roomService[0], label: "  Nomor   kamar " }, ...roomService.slice(1)]);
    expect(parsed.map((f) => f.id)).toEqual(["room", "bed", "wing"]);
    expect(parsed[0]).toMatchObject({ label: "Nomor kamar", labelEn: "Room number", type: "number", required: true, placeholder: "1205", options: [] });
    expect(parsed[1]).toMatchObject({ required: false, help: "Kosongkan bila kamar hanya satu bed.", labelEn: "Bed number", placeholder: null });
    expect(parsed[2].options).toEqual([
      { id: "a", label: "Gedung A", labelEn: "Building A" },
      { id: "b", label: "Gedung B", labelEn: null },
    ]);
  });

  it("refuses an empty form, too many fields, and a label used twice", () => {
    expect(problemOf(() => parseFormFields([])).message).toMatch(/minimal satu/);
    const many = Array.from({ length: FORM_LIMITS.fields + 1 }, (_, i) => ({ id: `f${i}`, label: `Q${i}`, type: "text" }));
    expect(problemOf(() => parseFormFields(many)).message).toMatch(/Paling banyak/);
    expect(problemOf(() => parseFormFields([roomService[0], { ...roomService[1], label: "nomor KAMAR" }])).message).toMatch(/dua kali/);
  });

  it("refuses an unknown type, a bad id, a missing label and a choice without two options", () => {
    expect(problemOf(() => parseFormFields([{ ...roomService[0], type: "date" }])).message).toMatch(/tidak dikenal/);
    expect(problemOf(() => parseFormFields([{ ...roomService[0], id: "Room<1>" }])).message).toMatch(/tidak valid/);
    expect(problemOf(() => parseFormFields([{ ...roomService[0], label: "  " }])).message).toMatch(/wajib/);
    expect(problemOf(() => parseFormFields([{ ...roomService[2], options: [{ id: "a", label: "A" }] }])).message).toMatch(/dua pilihan/);
    expect(problemOf(() => parseFormFields([{ ...roomService[2], options: [{ id: "a", label: "A" }, { id: "a", label: "B" }] }])).message).toMatch(/dua kali/);
  });

  it("refuses labels and help over their limits", () => {
    expect(problemOf(() => parseFormFields([{ ...roomService[0], label: "x".repeat(FORM_LIMITS.label + 1) }])).message).toMatch(/maksimal/);
    expect(problemOf(() => parseFormFields([{ ...roomService[0], help: "x".repeat(FORM_LIMITS.help + 1) }])).message).toMatch(/maksimal/);
    expect(problemOf(() => parseFormName("x".repeat(FORM_LIMITS.name + 1))).message).toMatch(/maksimal/);
    expect(parseFormName("  Room Service  ")).toBe("Room Service");
  });
});

describe("checkFormAnswers", () => {
  it("snapshots label and value in the form's order, with the choice's label", () => {
    expect(checkFormAnswers(fields(), { wing: "b", room: " 1205 ", bed: "B" })).toEqual([
      { fieldId: "room", label: "Nomor kamar", value: "1205" },
      { fieldId: "bed", label: "Nomor bed", value: "B" },
      { fieldId: "wing", label: "Gedung", value: "Gedung B" },
    ]);
  });

  it("leaves out an optional field left empty and ignores answers to fields the form no longer has", () => {
    expect(checkFormAnswers(fields(), { room: "7", wing: "a", bed: "  ", old: "x" })).toEqual([
      { fieldId: "room", label: "Nomor kamar", value: "7" },
      { fieldId: "wing", label: "Gedung", value: "Gedung A" },
    ]);
  });

  it("refuses a missing required answer, naming the field", () => {
    const error = problemOf(() => checkFormAnswers(fields(), { wing: "a" }));
    expect(error.fieldId).toBe("room");
    expect(error.message).toBe("Nomor kamar wajib diisi.");
    expect(problemOf(() => checkFormAnswers(fields(), { room: "  ", wing: "a" })).fieldId).toBe("room");
  });

  it("refuses a number that is not digits, or too long", () => {
    expect(problemOf(() => checkFormAnswers(fields(), { room: "12A", wing: "a" })).fieldId).toBe("room");
    expect(problemOf(() => checkFormAnswers(fields(), { room: "-3", wing: "a" })).fieldId).toBe("room");
    expect(problemOf(() => checkFormAnswers(fields(), { room: "1".repeat(FORM_LIMITS.digits + 1), wing: "a" })).message).toMatch(/angka/);
  });

  it("refuses a choice the form does not offer", () => {
    const error = problemOf(() => checkFormAnswers(fields(), { room: "1", wing: "Gedung A" }));
    expect(error.fieldId).toBe("wing");
    expect(error.message).toMatch(/tidak tersedia/);
  });

  it("refuses a text answer that is too long", () => {
    const error = problemOf(() => checkFormAnswers(fields(), { room: "1", wing: "a", bed: "x".repeat(FORM_LIMITS.text + 1) }));
    expect(error.fieldId).toBe("bed");
  });
});

describe("parseAnswerInput", () => {
  it("takes an object of field id to text, or nothing", () => {
    expect(parseAnswerInput(undefined)).toEqual({});
    expect(parseAnswerInput({ room: "1205" })).toEqual({ room: "1205" });
  });

  it("refuses other shapes before anything is stored", () => {
    expect(() => parseAnswerInput(["1205"])).toThrow(FormRuleError);
    expect(() => parseAnswerInput({ room: 1205 })).toThrow(FormRuleError);
    expect(() => parseAnswerInput({ "bad key": "x" })).toThrow(FormRuleError);
    expect(() => parseAnswerInput({ room: "x".repeat(1000) })).toThrow(FormRuleError);
    const many = Object.fromEntries(Array.from({ length: FORM_LIMITS.fields + 1 }, (_, i) => [`f${i}`, "x"]));
    expect(() => parseAnswerInput(many)).toThrow(FormRuleError);
  });
});

describe("readFormAnswers", () => {
  it("reads a stored snapshot and drops malformed entries", () => {
    expect(readFormAnswers([{ fieldId: "room", label: "Nomor kamar", value: "1205" }, { label: 3 }, null])).toEqual([
      { fieldId: "room", label: "Nomor kamar", value: "1205" },
    ]);
    expect(readFormAnswers(null)).toEqual([]);
  });
});

describe("where the answers are shown", () => {
  it("lists the answers in Counter's order detail, label then value, and nothing without answers", () => {
    const html = renderToStaticMarkup(
      createElement(GuestAnswers, { answers: [{ label: "Nomor kamar", value: "1205" }, { label: "Nomor bed", value: "B" }] }),
    );
    expect(html).toContain('aria-label="Jawaban tamu"');
    expect(html).toContain("<dt>Nomor kamar</dt><dd>1205</dd>");
    expect(html).toContain("<dt>Nomor bed</dt><dd>B</dd>");
    expect(renderToStaticMarkup(createElement(GuestAnswers, { answers: [] }))).toBe("");
    expect(renderToStaticMarkup(createElement(GuestAnswers, { answers: undefined }))).toBe("");
  });

  it("tells the guest which questions to fix before sending, in their language", () => {
    const en = getOrderingCopy("en").formProblem;
    expect(formErrors(fields(), { room: "12A", wing: "c" }, en)).toEqual({ room: en.number, wing: en.choice });
    expect(formErrors(fields(), {}, getOrderingCopy("id").formProblem)).toEqual({ room: "Wajib diisi.", wing: "Wajib diisi." });
    expect(formErrors(fields(), { room: "1205", wing: "a" }, en)).toEqual({});
  });
});

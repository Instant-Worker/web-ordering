import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  AnthropicMenuAssistant,
  buildExtractRequest,
} from "@/server/ai/anthropic";
import {
  MenuAssistantError,
  sniffMenuFileType,
} from "@/server/ai/menu-assistant";
import { EXTRACT_MENU_INSTRUCTIONS } from "@/server/ai/menu-prompt";
import {
  DRAFT_MAX_DISHES,
  flagUncertainPrices,
  parseMenuDraft,
  priceNeedsConfirmation,
} from "@/server/menu/draft";

describe("parseMenuDraft", () => {
  it("keeps a clean dish and its groups", () => {
    const result = parseMenuDraft({
      dishes: [
        {
          category: " Kopi ",
          name: "Es Kopi  Susu",
          description: null,
          price: 25000,
          groups: [
            {
              name: "Ukuran",
              minSelect: 1,
              maxSelect: 1,
              options: [
                { name: "Regular", priceDelta: 0 },
                { name: "Large", priceDelta: 5000 },
              ],
            },
          ],
        },
      ],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        dishes: [
          {
            category: "Kopi",
            name: "Es Kopi Susu",
            description: null,
            price: 25000,
            groups: [
              {
                name: "Ukuran",
                minSelect: 1,
                maxSelect: 1,
                options: [
                  { name: "Regular", priceDelta: 0 },
                  { name: "Large", priceDelta: 5000 },
                ],
              },
            ],
          },
        ],
      },
    });
  });

  it.each([25000.5, "25000", -1000, 1e12, null, undefined])(
    "treats a dish price of %j as not printed",
    (price) => {
      const result = parseMenuDraft({ dishes: [{ name: "Teh", price }] });
      expect(result.ok && result.value.dishes[0].price).toBeNull();
    },
  );

  it("allows a negative option price (a discount) but not a fractional one", () => {
    const result = parseMenuDraft({
      dishes: [
        {
          name: "Teh",
          price: 8000,
          groups: [
            {
              name: "Gula",
              options: [
                { name: "Tanpa gula", priceDelta: -1000 },
                { name: "Madu", priceDelta: 1.5 },
              ],
            },
          ],
        },
      ],
    });
    expect(result.ok && result.value.dishes[0].groups[0].options).toEqual([
      { name: "Tanpa gula", priceDelta: -1000 },
      { name: "Madu", priceDelta: null },
    ]);
  });

  it("drops nameless dishes, empty groups and duplicate options, and clamps selection counts", () => {
    const result = parseMenuDraft({
      dishes: [
        { name: "  " },
        "not a dish",
        {
          name: "Nasi Goreng",
          price: 30000,
          groups: [
            { name: "Kosong", options: [] },
            {
              name: "Topping",
              minSelect: 5,
              maxSelect: 9,
              options: [
                { name: "Telur" },
                { name: "telur" },
                { name: "Kerupuk" },
              ],
            },
          ],
        },
      ],
    });
    expect(result.ok && result.value.dishes).toEqual([
      {
        category: null,
        name: "Nasi Goreng",
        description: null,
        price: 30000,
        groups: [
          {
            name: "Topping",
            minSelect: 2,
            maxSelect: 2,
            options: [
              { name: "Telur", priceDelta: null },
              { name: "Kerupuk", priceDelta: null },
            ],
          },
        ],
      },
    ]);
  });

  it("refuses input that is not a menu or is too long", () => {
    expect(parseMenuDraft("menu").ok).toBe(false);
    expect(parseMenuDraft({ dishes: "x" }).ok).toBe(false);
    expect(
      parseMenuDraft({
        dishes: Array.from({ length: DRAFT_MAX_DISHES + 1 }, () => ({
          name: "a",
        })),
      }),
    ).toEqual({
      ok: false,
      error: `Menu terlalu panjang. Maksimal ${DRAFT_MAX_DISHES} item menu sekali import.`,
    });
  });
});

describe("menu extraction prompt", () => {
  it("keeps the guardrails the owner relies on", () => {
    expect(EXTRACT_MENU_INSTRUCTIONS).toMatch(/Never estimate a price/);
    expect(EXTRACT_MENU_INSTRUCTIONS).toMatch(/halal/);
    expect(EXTRACT_MENU_INSTRUCTIONS).toMatch(
      /Transcribe only what is printed/,
    );
  });
});

/** A complete API message around the given content, typed like the SDK's own. */
function message(
  stop_reason: Anthropic.Message["stop_reason"],
  content: Anthropic.ContentBlock[],
): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 } as Anthropic.Usage,
  } as Anthropic.Message;
}
const toolUse = (input: unknown): Anthropic.ToolUseBlock =>
  ({
    type: "tool_use",
    id: "t",
    name: "record_menu",
    input,
  }) as Anthropic.ToolUseBlock;

describe("Anthropic menu assistant", () => {
  const photo = { mediaType: "image/jpeg" as const, data: Buffer.from("jpeg") };
  const pdf = {
    mediaType: "application/pdf" as const,
    data: Buffer.from("pdf"),
  };

  it("sends images and PDFs and forces the record_menu tool", () => {
    const request = buildExtractRequest([photo, pdf], "test-model");
    expect(request.model).toBe("test-model");
    expect(request.tool_choice).toEqual({ type: "tool", name: "record_menu" });
    const content = request.messages[0].content as {
      type: string;
      source?: { media_type: string; data: string };
    }[];
    expect(content.map((block) => block.type)).toEqual([
      "image",
      "document",
      "text",
    ]);
    expect(content[0].source).toMatchObject({
      media_type: "image/jpeg",
      data: Buffer.from("jpeg").toString("base64"),
    });
  });

  it("returns the tool input", async () => {
    const assistant = new AnthropicMenuAssistant(async () =>
      message("tool_use", [toolUse({ dishes: [] })]),
    );
    expect(await assistant.extractMenu([photo])).toEqual({ dishes: [] });
  });

  it("turns API failures, missing tool calls and truncation into messages staff can act on", async () => {
    const failing = new AnthropicMenuAssistant(async () => {
      throw new Error("503");
    });
    await expect(failing.extractMenu([photo])).rejects.toThrow(
      MenuAssistantError,
    );

    const noTool = new AnthropicMenuAssistant(async () =>
      message("end_turn", [
        { type: "text", text: "hi", citations: null } as Anthropic.TextBlock,
      ]),
    );
    await expect(noTool.extractMenu([photo])).rejects.toThrow(
      /tidak mengembalikan menu/,
    );

    const truncated = new AnthropicMenuAssistant(async () =>
      message("max_tokens", [toolUse({ dishes: [] })]),
    );
    await expect(truncated.extractMenu([photo])).rejects.toThrow(/per halaman/);
  });
});

describe("menu file type from its bytes", () => {
  it("knows JPEG, PNG, WebP and PDF, and nothing else", () => {
    const bytes = (...b: number[]) =>
      new Uint8Array([...b, ...new Array(16).fill(0)]);
    expect(sniffMenuFileType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(
      sniffMenuFileType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
    ).toBe("image/png");
    expect(
      sniffMenuFileType(
        bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50),
      ),
    ).toBe("image/webp");
    expect(sniffMenuFileType(new TextEncoder().encode("%PDF-1.7\n"))).toBe(
      "application/pdf",
    );
    expect(sniffMenuFileType(new TextEncoder().encode("<html>"))).toBeNull();
  });
});

describe("uncertain prices (#159)", () => {
  const dish = (patch: Record<string, unknown>) => ({
    category: null,
    name: "Spaghetti",
    description: null,
    price: 75000,
    groups: [],
    ...patch,
  });

  it("keeps other readings, without the price itself or duplicates, and never a confirmation from the source", () => {
    const parsed = parseMenuDraft({
      dishes: [
        dish({
          priceAlternatives: [15000, 75000, 15000, 1.5, "x"],
          priceConfirmed: true,
        }),
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.dishes[0]).toMatchObject({
      price: 75000,
      priceAlternatives: [15000],
      priceConfirmed: true,
    });
    const flagged = flagUncertainPrices(parsed.value).dishes[0];
    expect(flagged.priceAlternatives).toEqual([15000]);
    expect(flagged.priceConfirmed).toBeUndefined();
    expect(priceNeedsConfirmation(flagged)).toBe(true);
  });

  it("drops alternatives when no price was read: an unread price is unknown, not uncertain", () => {
    const parsed = parseMenuDraft({
      dishes: [dish({ price: null, priceAlternatives: [15000] })],
    });
    expect(
      parsed.ok && parsed.value.dishes[0].priceAlternatives,
    ).toBeUndefined();
  });

  it("reads a price under Rp1.000 as possibly in thousands", () => {
    const flagged = flagUncertainPrices({
      dishes: [dish({ price: 25 }), dish({ price: 25000 }), dish({ price: 0 })],
    }).dishes;
    expect(flagged.map((d) => d.priceAlternatives)).toEqual([
      [25000],
      undefined,
      undefined,
    ]);
    expect(flagged.map(priceNeedsConfirmation)).toEqual([true, false, false]);
    expect(
      priceNeedsConfirmation({ ...flagged[0], priceConfirmed: true }),
    ).toBe(false);
  });

  it("asks the AI for other readings instead of a guess", () => {
    expect(EXTRACT_MENU_INSTRUCTIONS).toMatch(/priceAlternatives/);
    expect(EXTRACT_MENU_INSTRUCTIONS).toMatch(/Never estimate a price/);
  });
});

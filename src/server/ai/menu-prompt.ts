/**
 * Instructions and output schema for reading a menu. Kept apart from the provider so the rules
 * (transcribe only, never guess a price, no claims) are reviewed in one place and tested.
 */
export const EXTRACT_MENU_INSTRUCTIONS = `You transcribe an Indonesian restaurant or cafe menu from the attached photos or PDF into structured data.

Rules:
- Transcribe only what is printed. Do not add dishes, categories, descriptions, or options that are not on the menu.
- Prices are whole rupiah. "25K", "25rb" and "25.000" are 25000. If a dish has no readable price, set price to null. Never estimate a price.
- Keep dish and category names as printed, including Indonesian words. Fix only obvious OCR errors such as broken spacing.
- description: copy the menu's own description if one is printed, otherwise null. Do not write marketing text.
- Never add claims that are not printed, such as halal, spicy level, allergens, "best seller" or "favorit".
- groups: choices printed for a dish or a section (size, sugar level, toppings, add-ons). priceDelta is the extra price printed for that choice, 0 when it says free or no extra, null when unknown. Use minSelect 1 and maxSelect 1 for a required single choice such as size; minSelect 0 for optional add-ons. When one set of choices is printed for a whole section, attach it to every dish in that section.
- If a size changes the price (for example Regular 18000, Large 22000), make the smallest size the dish price and put the others as options with the difference as priceDelta.
- If nothing on the image is a menu, return an empty dishes list.`;

export const MENU_DRAFT_TOOL = {
  name: "record_menu",
  description: "Record the dishes transcribed from the menu.",
  input_schema: {
    type: "object" as const,
    properties: {
      dishes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            category: { type: ["string", "null"] },
            name: { type: "string" },
            description: { type: ["string", "null"] },
            price: { type: ["integer", "null"], description: "Whole rupiah as printed, null if not printed." },
            groups: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  minSelect: { type: "integer" },
                  maxSelect: { type: "integer" },
                  options: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        name: { type: "string" },
                        priceDelta: { type: ["integer", "null"] },
                      },
                      required: ["name", "priceDelta"],
                    },
                  },
                },
                required: ["name", "minSelect", "maxSelect", "options"],
              },
            },
          },
          required: ["category", "name", "description", "price", "groups"],
        },
      },
    },
    required: ["dishes"],
  },
};

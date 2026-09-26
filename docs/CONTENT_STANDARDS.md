# Content Standards

Use the installed [`no-ai-slop`](https://github.com/petergyang/no-ai-slop) skill whenever writing or editing customer-facing copy, product prose, or project documentation.

## Voice

Nostro copy should sound like a real cafe speaking to a guest. Keep merchant-provided vocabulary, humour, rhythm, and restraint. Do not replace specific language with polished but generic restaurant copy.

For other merchants, treat voice as configuration and approved content. Do not reuse Nostro's tone as the platform default.

## Writing rules

- State the useful point early.
- Prefer names, prices, actions, time estimates, and concrete consequences over abstract claims.
- Use direct verbs and short sentences when they improve clarity. Vary sentence length when the copy benefits from it.
- Keep one term for one concept. Do not rotate synonyms for style.
- Use headings and lists only when they make scanning easier.
- Keep errors calm and actionable: say what happened, whether payment was taken, and what the guest can do next.
- Make checkout and payment language precise. A browser callback cannot claim an order is paid until the server verifies Midtrans status.

## Do not write

- Generic claims such as “premium experience,” “culinary journey,” or “crafted to perfection” without approved evidence.
- Fake urgency, popularity, scarcity, or social proof.
- Invented ingredients, allergens, dietary labels, preparation methods, provenance, ratings, or availability.
- Throat-clearing introductions, dramatic reveals, fake-profound endings, repetitive summaries, or commentary telling the reader what is important.
- Decorative emoji headings, excessive bold text, stacked fragments, or formulaic card copy.

## Source ownership

The merchant is authoritative for dish names, descriptions, prices, customizations, and availability, entered through Servana Studio (ADR-007). Preserve source identifiers and record who approved an override. Do not silently rewrite operational menu data to make it sound more marketable.

## Review checklist

Before shipping changed prose, check that:

1. every factual claim has an approved source;
2. the words fit the merchant rather than any restaurant;
3. the guest knows what to do next;
4. payment and order states are described accurately;
5. removing a sentence would not make the message less useful or less recognisably the merchant's voice.

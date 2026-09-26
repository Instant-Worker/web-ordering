# Item Sheet Specification

## Overview

- Target: `src/components/ordering/ItemSheet.tsx`
- Reference: supplied screenshots 3–5 and live item drawers
- Interaction model: modal form with radio, checkbox, note, and quantity controls

## DOM structure

Backdrop, sticky dish header, scrollable customization body, note field, and sticky action footer.

## Reference measurements

- Reference drawer is fixed to the bottom with top corner radius around 8–12px; the adaptation uses 26px for clearer separation.
- Reference primary button: 48px high, 12px radius, white text.
- Reference sheet z-index is `999999`; this application uses a scoped z-index of 100.
- The background dims to approximately 68% black.

## States and behavior

- Escape, close button, or backdrop closes the sheet.
- Required groups show an inline error until valid, then a completed state.
- Radio groups enforce one selection; optional checkbox groups enforce their maximum.
- Note length is limited to 200 characters.
- Quantity cannot fall below one inside a new-item sheet.
- Focus moves to the close button on open and the first invalid group on failed submission.

## Responsive behavior

- Mobile: up to 88dvh with a fixed footer and independently scrolling body.
- Desktop: same maximum width as the app shell and rounded bottom corners.

# Menu Browse Specification

## Overview

- Target: `src/components/ordering/MenuExperience.tsx`
- Reference: live `/home`
- Interaction model: search, click-driven category filters, horizontal navigation, and modal item selection

## DOM structure

Header, service pill, search, category rail, fixture notice, item grid, and persistent cart bar.

## Reference measurements

- Search field: roughly 50px high with a light border and rounded corners.
- Category items: horizontal, active underline, about 47px high.
- Source cards use two columns on mobile with image-first composition.
- Cart action is fixed to the bottom and displays quantity, total, and destination.

## States and behavior

- Search and category filters combine.
- Empty filters show a direct recovery message.
- Every card opens the item sheet.
- Cart bar appears only after the first line is added.

## Assets

No target or invented food photography is used. Abstract merchant-theme artwork is visibly marked as demo content until licensed Nostro images arrive.

## Responsive behavior

- 375px and above: two-column cards.
- Below 375px: single column.
- Desktop: centered 620px ordering shell.

# Cart and Checkout Specification

## Overview

- Targets: `src/components/ordering/CartExperience.tsx` and `CheckoutExperience.tsx`
- Reference: supplied screenshots 6–7 and live `/cart`
- Interaction model: route navigation, quantity changes, suggestion item sheets, payment-method selection, and safe payment notice

## DOM structure

Cart header, horizontal suggestion rail, order paper, line controls, service/totals summary, fixed review action, payment review, channel choices, and fixed Midtrans action.

## Reference measurements

- Source order heading: Figtree, 22px, 28px line height, 700 weight.
- Source fixed action: 48px high, 12px radius.
- Source totals and line actions use white surfaces over a muted gray canvas.

## States and behavior

- Decreasing a cart line from one removes it.
- Totals use integer rupiah and include customization price deltas.
- The channel (dine-in or takeaway) links back to the channel route.
- Payment channels come from store configuration.
- Continuing to Midtrans opens an explicit setup notice; it does not create or claim a payment.

## Content adaptation

The source pay-at-counter behavior conflicts with the accepted Midtrans launch decision and is not copied. Tax and service-charge copy states that the connected POS quote remains authoritative.

## Responsive behavior

- Mobile: fixed bottom action with safe-area padding.
- Desktop: centered 620px surface with the action dock aligned to that surface.

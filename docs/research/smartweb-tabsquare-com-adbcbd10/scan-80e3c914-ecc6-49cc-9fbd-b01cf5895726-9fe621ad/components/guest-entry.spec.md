# Guest Entry Specification

## Overview

- Target: `src/components/ordering/GuestEntry.tsx`
- Reference: supplied screenshot 1 and live `/login`
- Interaction model: click-driven guest continuation

## DOM structure

Merchant identity, store/context, guest panel, primary action, and preview footer.

## Reference measurements

- Mobile body font: Figtree, 16px, 24px line height.
- Reference content fills mobile and is centered on wide screens.
- Primary reference button: 48px high, 12px radius.
- Source accent: `rgb(255, 115, 0)`; adapted to merchant theme tokens rather than copied globally.

## States and behavior

- Continue as guest moves to service selection without collecting personal data.
- Primary button uses visible hover, active, and keyboard-focus states.

## Content adaptation

The source merchant identity, social sign-in, phone form, terms copy, and third-party logo are excluded. Nostro copy states that this is a preview and that payment is not connected.

## Responsive behavior

- Mobile: full viewport, single column.
- Desktop: centered ordering surface, maximum width 620px.

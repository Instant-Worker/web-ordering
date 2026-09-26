# Channel Picker Specification

## Overview

- Target: `src/components/ordering/ServiceModePicker.tsx`
- Reference: supplied screenshot 2 and live `/ordertype`
- Interaction model: click-driven single selection

## DOM structure

Merchant mark, instruction heading, two channel cards, and a change-at-checkout note.

## Reference measurements

- Source uses two large cards with orange service icons.
- Cards have white surfaces, subtle gray borders, and soft shadows.
- Mobile primary touch targets exceed 44px.

## States and behavior

- Dine in stores `DINE_IN`; takeaway stores `TAKEAWAY`.
- Selection persists through the shared order layout while navigating to the menu.
- The cart and checkout link back to this route for changes.

## Responsive behavior

- Mobile: cards stack for reliable one-hand use.
- Desktop: the same narrow shell is centered; no separate desktop navigation is introduced.

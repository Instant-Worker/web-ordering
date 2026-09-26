# Reference Behaviors

## Guest entry

- Guest is a direct action; no account or personal information is required.
- The next state asks for Dine In or Take Away before showing the menu.

## Menu

- Mobile layout is a centered, narrow ordering shell on wide screens.
- Search and horizontal category navigation stay near the top.
- Categories and product rows scroll horizontally.
- Item cards open a bottom sheet rather than navigating away.
- Adding an item updates a persistent checkout bar with quantity and total.

## Item sheet

- Fixed overlay with a dimmed backdrop and rounded top corners.
- Plain items still show quantity and a special-request field.
- Dishes with customization groups show required and optional sections.
- The primary action remains fixed at the bottom while customization content scrolls.
- Reference button height is 48px, radius 12px, and mobile body font is Figtree at 16px.

## Cart and checkout

- Cart opens as a dedicated route with a predictable back action.
- Recommendations are horizontal and secondary to the order summary.
- Quantity, notes, and edit controls stay on each line.
- The final action is fixed to the bottom safe area.
- The reference uses pay-at-counter; this implementation replaces it with a provider-neutral Midtrans handoff because that is the accepted project decision.

## Responsive findings

- At 390px the app fills the viewport.
- At 1440px the ordering surface is centered at roughly 376px while the surrounding canvas is muted gray.
- Touch targets use at least 44px for primary interactive controls.

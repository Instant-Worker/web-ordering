# Product Brief

## Vision

Servana Order turns the restaurant menu into a warm, confident mobile experience: customers discover food visually, understand options easily, pay smoothly, and know what happens next. It replaces the presentation layer of ESB Order. The merchant manages the menu in Servana Studio (ADR-007); ESB stays the restaurant's system for fulfilment.

The same platform must be launchable for another merchant mostly through configuration: a merchant record, theme, domain, stores, channels, menu, POS integration, payment provider, and content—not copied source code.

## First merchant: Nostro Cafe

- Merchant: `nostro-cafe` (provisional slug)
- Initial channel seen in ESB: Room Service Nostro Cafe, Nostro Cafe Indy Bintaro
- POS: ESB
- Checkout: Midtrans Snap, settling in IDR
- Primary device: customer smartphone opened from a QR code or a direct link
- Currency displayed and charged: IDR

For v1, prioritise QRIS and mobile e-wallets, with virtual accounts available if Nostro activates them. The exact methods shown at checkout are store configuration constrained by the methods enabled on the merchant's Midtrans account.

## What we observed in the current ESB Order page

The current page already surfaces useful live commerce data: many categories, dish names, prices, some descriptions, a room-service mode, and low-stock messaging. It was closed when reviewed, so checkout and item customisation could not be assessed.

Its opportunity is emotional and transactional clarity: it opens as a broad, dense menu catalogue with generic navigation and multiple repeated category labels. The restaurant's identity, food photography, recommendations, service context, item-detail storytelling, cart progress, and payment confidence are not prominent. Our design should improve those areas without disrupting the POS-driven menu truth.

## Customer experience requirements

1. A QR or shared URL opens the correct merchant, store, and channel (dine-in at a table, or takeaway) without an account.
2. A branded hero answers where the guest is and whether ordering is open.
3. Menu browsing supports visual category navigation, search, dietary/allergen information where supplied, recommendations, availability, and clear prices.
4. Dish detail makes required and optional customizations understandable, enforces selection rules, and supports a note when the merchant allows it.
5. A persistent cart shows quantity, total, and an obvious path to checkout.
6. Checkout shows the final IDR total, available Indonesian payment methods, payment expiry, and clear pending/failed/retry states.
7. Confirmation proves that payment is received and the order has reached ESB; live status communicates accepted, preparing, and ready/delivered when ESB makes that available.

## Platform configuration surface

Each merchant needs: identity/theme, domains, stores, channels, operating hours, tax/service-charge policy, payment configuration, POS provider credentials, content blocks, and feature flags. Each store may choose a different menu/service mode and merchant payment account.

## Non-goals for the first release

- Replacing ESB POS, kitchen display, inventory, or accounting.
- Native customer apps, customer accounts/loyalty, and delivery dispatch. (Servana Studio for menu and store configuration, and Servana Counter for cashiers, are in scope; see ADR-007. Automatic promotions were added at the owner's request; see ADR-044.)
- Storing raw card data or acting as a payment processor.
- Inventing menu facts. Menu content comes from the merchant through Servana Studio.

## Open business decisions

- Confirm whether the launch is only room service, and how room number/guest verification should work.
- Confirm which Midtrans account/entity receives settlement, which channels Nostro wants enabled, who absorbs transaction fees, and the refund/cancellation policy.
- Confirm whether Nostro already has a Midtrans merchant account or requires onboarding and production activation.
- Obtain ESB OMS/API access, menu/order webhook capability, supported channels, and failure/retry expectations.

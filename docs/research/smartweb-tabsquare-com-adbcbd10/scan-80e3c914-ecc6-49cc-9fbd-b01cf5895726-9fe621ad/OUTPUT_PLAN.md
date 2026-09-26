# Output Plan

- Source: `https://smartweb.tabsquare.com/scan/80e3c914-ecc6-49cc-9fbd-b01cf5895726`
- Application root: repository root
- Reference site key: `smartweb-tabsquare-com-adbcbd10`
- Reference page key: `scan-80e3c914-ecc6-49cc-9fbd-b01cf5895726-9fe621ad`
- Destination: `/order/nostro-cafe` and its service, menu, cart, and checkout routes
- Adaptation: preserve the interaction model, not the source merchant's identity, menu, photography, claims, currency, or payment policy
- Merchant boundary: all fixture records carry a merchant ID (`tenantId` in the current code); Nostro-specific values live in merchant configuration
- Integration boundary: ESB and Midtrans remain typed fixtures until credentials and contracts are supplied

The repository had no application routes before this build. Existing planning documents remain in place.

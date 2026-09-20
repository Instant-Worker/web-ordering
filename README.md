# Nostro Ordering Platform

A multi-tenant, mobile-first restaurant ordering platform. The first merchant is **Nostro Cafe**, whose menu, options, availability, and submitted orders will integrate with ESB POS. Checkout is designed around **Midtrans Snap**, with QRIS and Indonesian payment methods in IDR.

This repository starts with product and technical decisions before application code. Read these in order:

1. [Product brief](docs/PRODUCT.md)
2. [Architecture](docs/ARCHITECTURE.md)
3. [Integration contracts](docs/INTEGRATIONS.md)
4. [Decisions and delivery roadmap](docs/DECISIONS.md)
5. [Contributor guidance](AGENTS.md)

## Principles

- Make ordering feel like a polished cafe experience, not a POS screen.
- Treat ESB as the operational source of truth; never duplicate its business logic blindly.
- Build one configurable platform, not a one-off Nostro site.
- A confirmed payment and a successful ESB order are separate facts. Both must be recorded and reconciled.
- Do not put POS credentials, Midtrans Server Keys, or webhook secrets in browser code.

## Status

No application code has been created yet. The next milestone is a thin end-to-end vertical slice: tenant resolution, a menu read through a mocked ESB adapter, cart customisation, Midtrans sandbox checkout, verified payment notification, confirmation, and a mock order submission.

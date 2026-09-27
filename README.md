# Servana

Servana is a multi-merchant restaurant ordering platform with three services: Servana Order, Servana Studio and Servana Counter. The first merchant is **Nostro Cafe**, whose menu, options, availability, and submitted orders will integrate with ESB POS. Checkout is designed around **Midtrans Snap**, with QRIS and Indonesian payment methods in IDR.

This repository starts with product and technical decisions before application code. Read these in order:

1. [Product brief](docs/PRODUCT.md)
2. [Architecture](docs/ARCHITECTURE.md)
3. [Integration contracts](docs/INTEGRATIONS.md)
4. [Decisions and delivery roadmap](docs/DECISIONS.md)
5. [Content standards](docs/CONTENT_STANDARDS.md)
6. [Glossary](docs/GLOSSARY.md)
7. [Contributor guidance](AGENTS.md)

## Services

| Service | Who uses it | What it does | Where |
| --- | --- | --- | --- |
| **Public site** | Restaurant owners | Servana's marketing pages in Indonesian and English, with a demo request form | `/`, `/produk/*`, `/integrasi`, `/demo`; English under `/en` |
| **Servana Order** | Guests | QR table ordering, QR takeaway/dine-in, and e-menu (view only) | `/order/[merchant]` |
| **Servana Studio** | Merchant staff | Menu setup and store configuration | `/admin` |
| **Servana Counter** | Cashiers | Android app: ordering, payment, printing, stock in/out, open/close tables, table QR | Next.js screens in this repository inside an Android shell (ADR-022); server API at `/api/counter/v1` |

## Principles

- Make ordering feel like a polished cafe experience, not a POS screen.
- The merchant owns the menu in Servana Studio; POS integrations such as ESB receive it and fulfil orders (ADR-007).
- Build one configurable platform, not a one-off Nostro site.
- A confirmed payment and a successful ESB order are separate facts. Both must be recorded and reconciled.
- Do not put POS credentials, Midtrans Server Keys, or webhook secrets in browser code.

## Status

The first customer-facing preview is implemented at `/order/nostro-cafe`. Guests land on the menu, which covers dine-in or takeaway selection, recommended dishes, one-tap add, "goes well with" suggestions, dish customization, cart review, and the handoff point to Midtrans Snap. Guest copy is in Bahasa Indonesia by default with an English toggle (`src/lib/ordering/copy.ts`).

The public site's copy lives in `src/lib/marketing/content.ts`. It makes no claims without a source: no customer counts, percentages or testimonials. Integrations and Servana Kiosk are marked "Segera" until they ship; flip their `status` there. Every page leads to a WhatsApp chat with Servana sales (+62 878-3213-2821, override with `SERVANA_SALES_WHATSAPP`); the demo form writes the request into that chat. Why the page is built this way: `docs/research/LANDING_PAGE_CONVERSION.md`.

The visible menu is marked as fixture data. Replace it with the menu Nostro sets up in Servana Studio and licensed Nostro assets. Payment creation, verified notifications, confirmation, and POS submission remain the next integration milestone.

## Local development

Node.js 24 or newer is required.

```bash
npm install
cp .env.example .env.local   # set DATABASE_URL to a local PostgreSQL 16 database
npm run db:migrate           # applies db/migrations/*.sql
npm run db:seed              # development fixture: Nostro Cafe, one store
npm run dev
```

Open `http://localhost:3000`. To sign in to Servana Studio at `/admin`, create a staff user first:

```bash
ADMIN_PASSWORD='choose-a-password' npm run admin:create-user -- --email you@example.com --name "Your Name" --merchant nostro-cafe --role Owner
```

The home page links to each merchant's menu at `/admin/m/<merchant-slug>/menu`, where staff with `menu.write` add categories, dishes, and customization groups. An option can be a dish with groups of its own, which is how nested choices (bundle, drink, size, ice) are built; the database refuses loops and depth beyond `merchant_settings.max_modifier_depth`. Changing a base price or an option's extra price needs `menu.price`. Each dish page also sets a price and availability per store and channel (`store_dish_prices`); an empty price means the base price. Price changes need `menu.price` and availability changes need `menu.availability`. Every change is written to `settings_audit_log`. With `ANTHROPIC_API_KEY` set, "Import dari foto menu" reads a photo or PDF of an existing menu with Claude into a draft the owner reviews before it is saved; a dish whose price or an option's extra price was not readable is saved inactive.

Servana Counter runs at `/counter`. Register a device with `npm run counter:register-device -- --merchant nostro-cafe --store TBT --code POS-01 --name "Kasir depan"`, enter the pairing code it prints, and sign in with a staff account that has `counter.access`. In a plain browser nothing prints on paper; turn on "Printer layar" on the Printer screen to see receipts and kitchen tickets on screen instead.

Dish photos need an S3-compatible bucket (ADR-013). Production runs Garage on Coolify. Create a bucket and an access key limited to it, then set the `STORAGE_*` variables from `.env.example`. Garage refuses anonymous reads, so set `STORAGE_PUBLIC_BASE_URL` to `https://<your domain>/media`, where the app serves the files itself. Set it at build time too. With a bucket that allows anonymous reads (MinIO, R2), leave that variable unset. Without them, the photo section says upload is off.

Without `ADMIN_PASSWORD` a random password is generated and printed once. After adding a migration, run `npm run db:types` to regenerate `src/server/db/types.ts`. Database tests run when `TEST_DATABASE_URL` points to a disposable database (its `public` schema is dropped). End-to-end tests (Studio set-up, a guest order, Counter, the kitchen and CRM points) run against the production build with `npm run build` and then `E2E_DATABASE_URL=… npm run test:e2e`; see `e2e/README.md`. Run `npm run check` before opening a pull request.

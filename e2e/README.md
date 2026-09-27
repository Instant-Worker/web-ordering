# End-to-end tests

These tests drive the production build against a real PostgreSQL database, through the same screens and endpoints people use. `order-to-crm.spec.ts` covers one working day at Nostro Cafe Tebet, in order:

1. **Servana Studio.** The Owner sets both channels to pay at the counter and turns on cash. They add a 5% service charge on dine in, PB1 10% on the running total, and rounding to Rp100. They give Kopi Susu Gula Aren a required sugar choice and an optional extra shot, add a Counter device, and invite a cashier by link.
2. **Servana Counter.** The cashier pairs the tablet with the code from Studio, signs in and opens a shift.
3. **Servana Order.** A guest scans table 1, picks sugar and an extra shot, and checks the total against the charge rules. They leave a phone number for points (a typo is caught on the page) and send the order.
4. **Counter.** The order shows up within 5 seconds without a reload, over the live socket. The cashier takes exact cash, and the kitchen marks the items served through the Counter API. The guest's status page moves to "Selesai" and "Lunas".
5. **CRM.** The scheduler endpoint relays the order. In Studio the guest is a member with 6 points, found by the phone number.
6. A second order from the same guest is cancelled at the counter and earns nothing. Running the tick again changes nothing.
7. A walk-in at the Counter till gives the same number in another format, and the points land on the same member.
8. A dish sold out in Studio has no add button on the guest menu. A price raised while a guest is at checkout is shown before the order is sent.
9. While the store is paused, the guest's order is refused. After the Owner reopens the store, the same order goes through.

## Running them

You need Node 24, a disposable PostgreSQL 16 database, and Chromium for Playwright.

```sh
npm run build
E2E_DATABASE_URL=postgres://postgres@127.0.0.1:5432/servana_e2e npm run test:e2e
```

- **The database is wiped.** `scripts/e2e-server.mts` drops and rebuilds the `public` schema of `E2E_DATABASE_URL`, loads the dev seed and creates the Owner (`scripts/e2e-prepare.mts`), then starts `.next/standalone/server.js` on port 3100 (`E2E_PORT`). The Counter live socket uses its default port, 3901.
- **Use your own Chromium.** If Playwright's own Chromium is not installed, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to one that is.
- **Failures leave evidence.** A failed step keeps a trace and screenshots in `test-results/`. Open them with `npx playwright show-trace`.

The steps share one database and build on each other, so they run one at a time, in file order. `npm run test` (Vitest) does not run them, and CI does not run them yet: the runner has no PostgreSQL.

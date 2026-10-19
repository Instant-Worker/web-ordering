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
9. While the store is paused, a guest who already had a cart is refused at checkout. A guest who opens the menu now sees that online orders are paused and has nothing to add. After the Owner reopens the store, the order goes through.
10. When the Owner switches the store to e-menu, guests see the menu with a note to order at the cashier, in Indonesian and English, and cannot add anything.

`studio-autosave.spec.ts` checks that the item editor, which saves itself, loses no edit (#257). It holds one save at a time in the browser, then:

1. types again while the first save is running, and the newer price is saved after it;
2. leaves the editor with an edit queued behind a running save, and the editor sends it after that save;
3. leaves while a save the server refuses is running, and the menu page says which form did not save and why;
4. leaves while a save is cut off, and "Simpan lagi" on the menu page sends the same price again.

It signs in by itself and only changes Hot Americano's price, so it runs on its own: `npx playwright test e2e/studio-autosave.spec.ts`.

`studio-photo.spec.ts` checks large photos from a phone camera (#263). Quick add makes them smaller on the phone, the save button reads "Menyiapkan foto…" until that is done, and the smaller copy is what is sent. A photo over 10 MB sent from the item editor is refused with a sentence. It needs photo upload switched on (`STORAGE_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY`, `_SECRET_KEY`). Both checks run before anything is stored, so an endpoint nothing listens on is enough. Without these settings the spec is skipped.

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

## Against a deployed server

`live/fresh-server.spec.ts` checks a deployed Servana from an empty database. It starts no server and resets nothing. Each run signs up a new merchant named "Servana Uji <date>-<random>" and leaves it behind. In that merchant, a new Owner:

1. adds a dish;
2. sets both channels to pay at the counter with cash;
3. pairs a Counter device and opens a shift;
4. takes and serves a guest's takeaway order.

The CRM tick then gives the guest points.

```sh
E2E_BASE_URL=https://servana.example.com E2E_CRON_SECRET=<the deployed CRM_CRON_SECRET> npm run test:e2e:live
```

Sign-up is rate-limited per network, so a handful of runs an hour is the most one machine can do.

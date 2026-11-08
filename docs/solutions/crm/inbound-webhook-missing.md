# A replaced WhatsApp session carries no webhook, so inbound goes quiet with no error

1. **What happened.** On 2026-11-08 the order agent answered nothing on the shared WhatsApp number. Two messages from the owner's own phone, `PESAN QAS` at 18:41 and 19:32 WIB, sat in the gateway's own `messages` table as `direction: incoming` and never reached the app: no row in `whatsapp_inbound_events`, no reply, no 4xx or 5xx in any log, and no retry, because the gateway had nowhere to deliver them.

   The number was relinked on 2026-10-28 and the gateway replaced its session: `fa061b0d-ae30-435e-81bb-c80f0a57c412` became `c6db177b-1838-4a6c-ab00-c18bb9d09061`. `OPENWA_SESSION_ID` on the `servana` app was updated to the new id, so the app was pointed at the right session. Its webhook was not: the row `b4adfd0d-c678-4e1e-aa4b-ada05f8ffa6b` belonged to the session that no longer existed, the new session had none, and the `webhooks` table held zero rows for it. The last stored inbound event is 2026-10-31 14:06 WIB; everything after that was received by the gateway and dropped.

   Sending was never affected, which is what hid it: the send path uses the API key, not the webhook. Verification codes for Kedai QA Satu were delivered through the same session at 18:39 and 18:40 WIB, minutes before the missing replies.

   Fixed by registering the webhook again on the current session (`2bbfe714-d154-487c-a06c-7c9a65121ad7`, events `message.received`, `message.ack`, `session.status`, HMAC secret equal to `OPENWA_WEBHOOK_SECRET`). `PESAN QAS-UTAMA` at 19:41 WIB then produced a conversation with store `UTAMA` and three answers, all `sent`.

2. **Why the tests missed it.** The webhook lives in the gateway's database, outside this repository, and CI has no gateway. `tests/openwa-inbound.test.ts` calls the route with a signed body, so it proves the receiver works and says nothing about whether anything is pointed at it. `docs/INTEGRATIONS.md` lists registering the webhook as step 3 of one-time setup, which reads as done once, not as a step that repeats whenever the session changes.

3. **The rule.** A session id is not the number: relinking a number creates a new session, and the webhook belongs to the session, not the number. After any relink or session recreate, register the webhook again and confirm `lastTriggeredAt` moves. When inbound goes quiet while sends still work, read `GET /api/sessions/{OPENWA_SESSION_ID}/webhooks` before reading any application code, then confirm a real message lands in `whatsapp_inbound_events`; a passing send test says nothing about replies.

4. **Where it is enforced now.** Review only, plus the re-register step in `docs/INTEGRATIONS.md`. Open: nothing in the app notices an inbound channel that has stopped receiving. There is no scheduled job yet that compares the gateway's webhook list with `OPENWA_SESSION_ID` and reports a mismatch.

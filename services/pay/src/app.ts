import { Hono } from "hono";

export type Env = { Variables: { requestId: string } };

/** The stable error body of every non-2xx answer (openapi.yaml, Error). */
export function errorBody(code: string, message: string, requestId: string) {
  return { error: { code, message, request_id: requestId } };
}

export function createApp(): Hono<Env> {
  const app = new Hono<Env>();

  app.use(async (c, next) => {
    c.set("requestId", c.req.header("x-request-id") ?? crypto.randomUUID());
    await next();
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.notFound((c) => c.json(errorBody("not_found", "No such route", c.get("requestId")), 404));
  app.onError((error, c) => {
    console.error("unhandled", error instanceof Error ? error.message : "unknown");
    return c.json(errorBody("internal_error", "Something went wrong", c.get("requestId")), 500);
  });
  return app;
}

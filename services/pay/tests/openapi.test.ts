import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Json = Record<string, unknown>;
const spec = parse(readFileSync(path.join(import.meta.dirname, "../openapi.yaml"), "utf8")) as Json;

function refs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") out.push(v);
      else refs(v, out);
    }
  }
  return out;
}

describe("openapi.yaml", () => {
  it("is OpenAPI 3.1", () => expect(spec.openapi).toMatch(/^3\.1\./));

  it("resolves every $ref", () => {
    for (const ref of refs(spec)) {
      let node: unknown = spec;
      for (const part of ref.replace(/^#\//, "").split("/")) node = (node as Json | undefined)?.[part];
      expect(node, ref).toBeDefined();
    }
  });

  it("gives every operation a unique operationId", () => {
    const ids: string[] = [];
    for (const item of Object.values(spec.paths as Json)) {
      for (const [method, op] of Object.entries(item as Json)) {
        if (["get", "post", "put", "delete"].includes(method)) ids.push(String((op as Json).operationId));
      }
    }
    expect(ids.length).toBeGreaterThan(5);
    expect(ids.every((id) => id !== "undefined")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("requires Idempotency-Key on every POST that creates something", () => {
    for (const [route, item] of Object.entries(spec.paths as Json)) {
      const post = (item as Json).post as Json | undefined;
      // Not keyed: the token call; a stream ticket (one use, 60 seconds); a subscription (its secret must not be kept in a stored answer, and a duplicate is
      // harmless and can be disabled); a sandbox test (each call is a new, harmless charge outside any payment); and replay, which only moves a dead delivery to pending and so repeats safely.
      if (!post || ["/auth/token", "/stream/tickets", "/subscriptions", "/deliveries/{id}/replay", "/merchants/{merchant_id}/gateways/{provider}/tests"].includes(route)) continue;
      expect(JSON.stringify(post.parameters), route).toContain("IdempotencyKey");
    }
  });
});

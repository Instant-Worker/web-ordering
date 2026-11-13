import { randomUUID } from "node:crypto";
import { fetchTransport, parseJson, scrubSecrets, type HttpRequest, type HttpTransport } from "@/server/crm/providers/http";
import { ProviderError } from "@/server/crm/sender";
import type { ProviderState, SessionInfo, WaSessionProvider } from "./session-provider";

/*
 * OpenWA's sessions API, so a merchant can link its own number by scanning a QR code in Studio (ORD2-08 part e2).
 * Taken from OpenWA's published openapi.json (version 0.30.0). ASSUMPTION until the first run on the owner's
 * instance: the routes and answers below behave as the document says.
 * - POST /api/sessions { name } -> { id, status }; POST /api/sessions/{id}/start; DELETE /api/sessions/{id}.
 * - GET /api/sessions/{id} -> { status: created | initializing | qr_ready | authenticating | ready | disconnected
 *   | action_required | failed, phone }; GET /api/sessions/{id}/qr -> { qrCode: "data:image/png;base64,...", status }.
 * - POST /api/sessions/{id}/webhooks { url, events, secret }: so a guest's reply and BERHENTI on the merchant's
 *   number reach the same inbound route as the Servana number (signed with OPENWA_WEBHOOK_SECRET). Skipped when
 *   the secret or the public address is not set; outbound messages work without it.
 * Servana's API key needs the role that may create sessions; the key of one session (ADR-073) is not enough.
 */

export interface OpenWaSessionsConfig {
  baseUrl: string;
  apiKey: string;
  webhook: { url: string; secret: string } | null;
}

type Env = Record<string, string | undefined>;

/** The base URL and key, plus the inbound webhook when its secret and an https public address are set. Null without OpenWA. */
export function openWaSessionsConfig(env: Env): OpenWaSessionsConfig | null {
  const baseUrl = env.OPENWA_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = env.OPENWA_API_KEY?.trim();
  if (!baseUrl || !apiKey) return null;
  const secret = env.OPENWA_WEBHOOK_SECRET?.trim();
  const site = [env.SITE_URL, env.ORDER_BASE_URL].map((v) => v?.trim().replace(/\/+$/, "")).find((v) => v && /^https:\/\//i.test(v));
  return { baseUrl, apiKey, webhook: secret && secret.length >= 16 && site ? { url: `${site}/api/whatsapp/openwa/inbound`, secret } : null };
}

const STATE_OF: Record<string, ProviderState> = {
  created: "created",
  initializing: "created",
  qr_ready: "awaiting_scan",
  authenticating: "awaiting_scan",
  ready: "connected",
  disconnected: "disconnected",
  failed: "disconnected",
  // Whether this means a ban is not documented; only Servana lifts a block, so an unclear case stays "disconnected".
  action_required: "disconnected",
};

export class OpenWaSessionProvider implements WaSessionProvider {
  constructor(
    private readonly config: OpenWaSessionsConfig,
    private readonly transport: HttpTransport = fetchTransport(),
  ) {}

  private async call(method: "POST" | "GET" | "DELETE", path: string, body?: unknown, ok: readonly number[] = [200, 201]): Promise<Record<string, unknown> | null> {
    const request: HttpRequest = {
      method,
      url: `${this.config.baseUrl}${path}`,
      headers: { "x-api-key": this.config.apiKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : null,
    };
    const secrets = [this.config.apiKey, this.config.webhook?.secret ?? ""];
    let response;
    try {
      response = await this.transport(request);
    } catch (error) {
      throw new ProviderError(scrubSecrets(`OpenWA could not be reached: ${error instanceof Error ? error.message : "network error"}`, secrets), true);
    }
    if (!ok.includes(response.status)) throw new ProviderError(`OpenWA answered HTTP ${response.status}`, response.status >= 500 || response.status === 429, undefined, response.status);
    return parseJson(response.body);
  }

  async createSession(): Promise<{ sessionId: string }> {
    const json = await this.call("POST", "/api/sessions", { name: `merchant-${randomUUID().slice(0, 12)}` });
    const id = json?.id;
    if (typeof id !== "string" || !id) throw new ProviderError("OpenWA did not return a session id.", false);
    if (this.config.webhook) {
      try {
        await this.call("POST", `/api/sessions/${encodeURIComponent(id)}/webhooks`, { url: this.config.webhook.url, events: ["message.received"], secret: this.config.webhook.secret });
      } catch (error) {
        // A session without its webhook would send but never hear a reply or BERHENTI: do not leave it behind.
        await this.deleteSession(id).catch(() => undefined);
        throw error;
      }
    }
    return { sessionId: id };
  }

  async start(sessionId: string): Promise<void> {
    await this.call("POST", `/api/sessions/${encodeURIComponent(sessionId)}/start`);
  }

  async state(sessionId: string): Promise<SessionInfo> {
    const json = await this.call("GET", `/api/sessions/${encodeURIComponent(sessionId)}`, undefined, [200]);
    const state = STATE_OF[String(json?.status)];
    if (!state) throw new ProviderError("OpenWA gave a session status this code does not know.", false);
    const digits = typeof json?.phone === "string" ? json.phone.replace(/\D/g, "") : "";
    return { state, phone: digits ? `+${digits}` : null };
  }

  async qr(sessionId: string): Promise<string | null> {
    try {
      const json = await this.call("GET", `/api/sessions/${encodeURIComponent(sessionId)}/qr`, undefined, [200]);
      const code = json?.qrCode;
      return typeof code === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(code) ? code : null;
    } catch {
      return null;
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.call("DELETE", `/api/sessions/${encodeURIComponent(sessionId)}`, undefined, [200, 204, 404]);
  }
}

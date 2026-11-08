import { OTP_TTL_SECONDS } from "../guest";
import { ProviderError, type CounterCodeText, type MessageChannel, type ProviderLog, type MessageSender, type OutgoingMessage, type SendResult } from "../sender";
import { fetchTransport, parseJson, providerLog, retryableStatus, scrubSecrets, type HttpRequest, type HttpResponse, type HttpTransport } from "./http";

/*
 * WhatsApp through OpenWA, a self-hosted gateway that runs WhatsApp Web on an ordinary WhatsApp
 * account (ADR-073). The owner chose it on 2026-10-20 and runs it on the same Coolify as Servana.
 *
 * Taken from OpenWA's published OpenAPI document (openapi.json, version 0.25.0,
 * https://github.com/rmyndharis/OpenWA). ASSUMPTION until the first send on the owner's instance:
 * - Base URL from inside Coolify, e.g. http://openwa:2785; every route sits under /api.
 *   `X-API-Key: <key>`; Servana's key has the OPERATOR role, scoped to its session.
 * - Send: POST /api/sessions/{sessionId}/messages/send-text with { chatId: "<digits>@c.us", text }
 *   and an optional `Idempotency-Key` header (a retry with the same key and body within 24 hours
 *   replays the first answer). Answer 201 { messageId, timestamp }; 201 means handed to the session,
 *   not delivered.
 * - Errors are { statusCode, message, code? }. 409 means the session is not connected yet (retry),
 *   except code IDEMPOTENCY_OUTCOME_UNKNOWN: an earlier try may have sent it, so it is never retried.
 *   400 is a session never started or a number not on WhatsApp.
 * - A picture (`message.image`): POST .../messages/send-image with { chatId, url, caption } (openapi.json 0.29.1,
 *   `SendMediaMessageDto`; the gateway fetches the public address itself). Same answer and errors as send-text.
 *   ASSUMPTION until the first send on the owner's instance: the answer carries `messageId`, as send-text does.
 * - Free text: there are no approved templates, so the body Servana rendered is sent as it is, and a
 *   verification code goes as a short text of its own.
 *
 * Unofficial: WhatsApp can ban a number that sends like a bot. The owner decides what goes through it.
 */

export interface OpenWaConfig {
  /** Without a trailing slash, e.g. http://openwa:2785. */
  baseUrl: string;
  apiKey: string;
  sessionId: string;
}

/** Reads the settings; null when the base URL, the API key or the session id is missing. */
export function openWaConfig(env: Record<string, string | undefined>): OpenWaConfig | null {
  const baseUrl = env.OPENWA_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = env.OPENWA_API_KEY?.trim();
  const sessionId = env.OPENWA_SESSION_ID?.trim();
  if (!baseUrl || !apiKey || !sessionId) return null;
  return { baseUrl, apiKey, sessionId };
}

/** A phone as an OpenWA chat id: digits with the country code, then "@c.us". Local 08xx numbers become 628xx. */
export function openWaChatId(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return `${digits.startsWith("0") ? `62${digits.slice(1)}` : digits}@c.us`;
}

/**
 * The verification code message (teks-pesan §5, canvas v61): the code first, so it reads in the
 * notification without opening the chat, then who sends it and the warning the code's safety rests on.
 * The same for every merchant; only the sender name ({{cabang}}) changes, kept to one plain line.
 */
export function otpText(code: string, senderName?: string | null): string {
  const name = (senderName ?? "").replace(/[\s*_~`]+/g, " ").trim();
  const minutes = Math.round(OTP_TTL_SECONDS / 60);
  return `*${code}* adalah kode verifikasi ${name || "Anda"}. Berlaku ${minutes} menit. Jangan berikan kode ini ke siapa pun, termasuk staf kami.`;
}

const plainName = (name: string) => name.replace(/[\s*_~`]+/g, " ").trim();

/**
 * Counter's code (#403), read out by the guest to the cashier, in the PM's words on #607. The guest
 * page's warning "termasuk staf kami" would contradict the till, so this one warns against phone and
 * chat only. Brand and store come from the merchant's settings.
 */
export function counterOtpText(code: string, text: CounterCodeText): string {
  return `Kode ${plainName(text.brand)} kamu: ${code}. Sebutkan kode ini ke kasir ${plainName(text.store)} untuk melihat ${text.unit} dan memakai voucher. Berlaku ${text.minutes} menit. Jangan bagikan kode ini lewat telepon atau chat.`;
}

/** The JSON body of one message. Exported for tests. */
export function openWaPayload(message: OutgoingMessage): { chatId: string; text: string; linkPreview: boolean } {
  const text = message.otp
    ? message.otp.counter
      ? counterOtpText(message.otp.code, message.otp.counter)
      : otpText(message.otp.code, message.otp.senderName)
    : message.body.trim();
  if (!text) throw new ProviderError("Pesan WhatsApp ini kosong.", false);
  // A preview fetch would leak the link (a consent link carries its token) to a page fetch; links stay plain.
  return { chatId: openWaChatId(message.to), text, linkPreview: false };
}

/** The JSON body of one picture: the caption is the message's body, cut to WhatsApp's 1024. Exported for tests. */
export function openWaImagePayload(message: OutgoingMessage & { image: { url: string } }): { chatId: string; url: string; caption?: string } {
  if (!/^https:\/\//i.test(message.image.url)) throw new ProviderError("Alamat gambar WhatsApp harus https.", false);
  const caption = message.body.trim().slice(0, 1024);
  return { chatId: openWaChatId(message.to), url: message.image.url, ...(caption ? { caption } : {}) };
}

function openWaReason(json: Record<string, unknown> | null, status: number): string {
  const message = json?.message;
  if (Array.isArray(message)) return message.map(String).join("; ");
  if (typeof message === "string") return message;
  return `HTTP ${status}`;
}

/** Whether OpenWA's refusal can pass on a later try. */
export function openWaRetryable(status: number, code: unknown): boolean {
  // The key is taken by a send that may have gone out; every retry would get the same answer.
  if (code === "IDEMPOTENCY_OUTCOME_UNKNOWN" || code === "IDEMPOTENCY_KEY_REUSED") return false;
  return retryableStatus(status);
}

/**
 * OpenWA's session is not connected (409 without an idempotency code): the number is logged out or
 * the phone is offline. Retried like any 409, and it pauses WhatsApp promos (ADR-071).
 */
export class OpenWaSessionDown extends ProviderError {
  constructor(message: string, log?: ProviderLog) {
    super(message, true, log, 409);
    this.name = "OpenWaSessionDown";
  }
}

export class OpenWaWhatsAppSender implements MessageSender {
  // OpenWA reports delivery by webhook only; the CRM tick polls no provider (ADR-035 as amended).
  readonly channels: readonly MessageChannel[] = ["whatsapp"];

  constructor(
    private readonly config: OpenWaConfig,
    private readonly transport: HttpTransport = fetchTransport(),
  ) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (message.channel !== "whatsapp") throw new ProviderError("The OpenWA sender only sends WhatsApp messages.", false);
    const secrets = [this.config.apiKey, message.otp?.code ?? ""];
    const request: HttpRequest = {
      method: "POST",
      url: `${this.config.baseUrl}/api/sessions/${encodeURIComponent(this.config.sessionId)}/messages/${message.image ? "send-image" : "send-text"}`,
      headers: {
        "x-api-key": this.config.apiKey,
        "content-type": "application/json",
        accept: "application/json",
        // The queue row id: a retry after a lost answer replays the first send instead of sending twice.
        "idempotency-key": message.id,
      },
      body: JSON.stringify(message.image ? openWaImagePayload({ ...message, image: message.image }) : openWaPayload(message)),
    };
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`OpenWA could not be reached: ${reason}`, secrets), true, providerLog("openwa", request, null, secrets, reason));
    }
    const log = providerLog("openwa", request, response, secrets);
    const json = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      const reason = scrubSecrets(`OpenWA refused the message: ${openWaReason(json, response.status)}`, secrets);
      if (response.status === 409 && openWaRetryable(response.status, json?.code)) throw new OpenWaSessionDown(reason, log);
      throw new ProviderError(reason, openWaRetryable(response.status, json?.code), log, response.status);
    }
    const id = json?.messageId;
    if (typeof id !== "string" || !id) {
      throw new ProviderError(scrubSecrets(`OpenWA did not return a message id: ${openWaReason(json, response.status)}`, secrets), false, log, response.status);
    }
    return { providerMessageId: id, log };
  }
}

/**
 * Whether OpenWA's session is connected: `GET /api/sessions/{sessionId}` answers `status: "ready"`
 * (openapi.json 0.25.0, `SessionResponseDto`). Every other status, refusal or network error is "not
 * connected", so promos keep waiting after a pause (ADR-071). ASSUMPTION until checked on the owner's
 * instance, like the send route.
 */
export async function openWaSessionReady(config: OpenWaConfig, transport: HttpTransport = fetchTransport()): Promise<boolean> {
  try {
    const response = await transport({
      method: "GET",
      url: `${config.baseUrl}/api/sessions/${encodeURIComponent(config.sessionId)}`,
      headers: { "x-api-key": config.apiKey, accept: "application/json" },
      body: null,
    });
    if (response.status !== 200) return false;
    return parseJson(response.body)?.status === "ready";
  } catch {
    // Unreachable is not connected; the caller keeps promos paused and asks again later.
    return false;
  }
}

import {
  ProviderError,
  ProviderNotConfigured,
  type DeliveryCheck,
  type DeliveryState,
  type MessageChannel,
  type MessageSender,
  type OutgoingMessage,
  type SendResult,
  type StatusQuery,
} from "../sender";
import { fetchTransport, parseJson, providerLog, retryableStatus, scrubSecrets, type HttpRequest, type HttpResponse, type HttpTransport } from "./http";

/*
 * WhatsApp through Mekari Qontak, an official Meta business solution provider (ADR-035). The product
 * owner chose Qontak "for now" on 2026-09-29; credentials and templates come later.
 *
 * ASSUMPTION: everything below about Qontak's API is taken from its public documentation and two
 * client libraries, not from a tested account. Check each point against the merchant's Qontak account
 * before going live:
 * - https://docs.qontak.com/docs/omnichannel-hub/08dd8ed375f87-whats-app-outbound-message-direct-api
 * - https://pkg.go.dev/github.com/impack-pratama/qontak/whatsapp/broadcasts/direct_message
 * - https://github.com/mekari-engineering/qontak-api-js/blob/main/WhatsAppBroadcastAPI.md
 *
 * - Base URL https://service-chat.qontak.com/api/open/v1, `Authorization: Bearer <access token>`.
 *   (Qontak also has a newer Mekari API at api.mekari.com signed with HMAC; not built.)
 * - Send: POST /broadcasts/whatsapp/direct with to_name, to_number (country code, no "+"),
 *   message_template_id, channel_integration_id, language.code and parameters.body as
 *   [{ key: "1", value: "<variable name>", value_text: "<text>" }, ...] in the template's order.
 *   An authentication template's copy-code button takes the code in parameters.buttons.
 *   Answer: { status: "success", data: { id, ... } }; data.id is the broadcast id.
 * - Status: GET /broadcasts/{id}/whatsapp/log, answering { status, data: [{ status:
 *   pending|sent|delivered|read|failed, whatsapp_error_message, created_at, ... }] }.
 * - Only approved templates can be sent; there is no free text. A CRM WhatsApp template without a
 *   Qontak template id waits in the queue until staff add one.
 */

export interface QontakConfig {
  accessToken: string;
  /** The WhatsApp number connected in Qontak (Settings, Channel integration). */
  channelIntegrationId: string;
  /** Approved authentication template for verification codes; without it no code is sent. */
  otpTemplateId: string | null;
  /** Whether the verification template has a copy-code button that takes the code. */
  otpCopyButton: boolean;
  /** Language of the approved templates, such as "id". */
  languageCode: string;
  baseUrl: string;
}

export const QONTAK_DEFAULT_BASE_URL = "https://service-chat.qontak.com/api/open/v1";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads the settings; null when the access token or the channel integration id is missing. */
export function qontakConfig(env: Record<string, string | undefined>): QontakConfig | null {
  const accessToken = env.QONTAK_ACCESS_TOKEN?.trim();
  const channelIntegrationId = env.QONTAK_CHANNEL_INTEGRATION_ID?.trim();
  if (!accessToken || !channelIntegrationId) return null;
  return {
    accessToken,
    channelIntegrationId,
    otpTemplateId: env.QONTAK_OTP_TEMPLATE_ID?.trim() || null,
    otpCopyButton: env.QONTAK_OTP_COPY_BUTTON?.trim().toLowerCase() !== "false",
    languageCode: env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "id",
    baseUrl: (env.QONTAK_BASE_URL?.trim() || QONTAK_DEFAULT_BASE_URL).replace(/\/+$/, ""),
  };
}

/** A number as Qontak takes it: digits with the country code, no "+". Local 08xx numbers become 628xx. */
export function qontakNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  return digits;
}

const TEMPLATE_VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** The variables that fill the numbered body parameters: as staff listed them, else in order of first use in the body. */
export function bodyVariableOrder(message: Pick<OutgoingMessage, "body" | "providerVariables">): string[] {
  if (message.providerVariables?.length) return [...message.providerVariables];
  const seen: string[] = [];
  for (const match of message.body.matchAll(TEMPLATE_VARIABLE)) if (!seen.includes(match[1])) seen.push(match[1]);
  return seen;
}

/** The JSON body of one direct message. Exported for tests. */
export function qontakPayload(message: OutgoingMessage, config: Pick<QontakConfig, "channelIntegrationId" | "otpTemplateId" | "otpCopyButton" | "languageCode">): Record<string, unknown> {
  const base = {
    // The name shows in Qontak's inbox; the member's first name when the message has one.
    to_name: message.variables?.nama?.trim() || qontakNumber(message.to),
    to_number: qontakNumber(message.to),
    channel_integration_id: config.channelIntegrationId,
    language: { code: config.languageCode },
  };
  if (message.otp) {
    if (!config.otpTemplateId) throw new ProviderNotConfigured("Template kode verifikasi Qontak belum diatur (QONTAK_OTP_TEMPLATE_ID).");
    return {
      ...base,
      to_name: qontakNumber(message.to),
      message_template_id: config.otpTemplateId,
      parameters: {
        body: [{ key: "1", value: "kode", value_text: message.otp.code }],
        ...(config.otpCopyButton ? { buttons: [{ index: "0", type: "url", value: message.otp.code }] } : {}),
      },
    };
  }
  const templateId = message.providerTemplateName?.trim();
  if (!templateId) throw new ProviderNotConfigured("Template WhatsApp ini belum punya ID template Qontak. Isi di Studio, lalu pesan dikirim otomatis.");
  if (!UUID.test(templateId)) throw new ProviderNotConfigured("ID template Qontak harus berupa UUID dari Qontak. Perbaiki di Studio, lalu pesan dikirim otomatis.");
  const body = bodyVariableOrder(message).map((name, index) => ({ key: String(index + 1), value: name, value_text: message.variables?.[name] ?? "" }));
  const empty = body.find((param) => !param.value_text.trim());
  // Meta refuses a template parameter without text, so this would fail at the provider anyway.
  if (empty) throw new ProviderError(`Variabel {{${empty.value}}} kosong untuk pesan ini.`, false);
  return { ...base, message_template_id: templateId, parameters: { body } };
}

/** Qontak's reason from an error answer, in whichever of the documented shapes it came. */
function qontakReason(json: Record<string, unknown> | null, status: number): string {
  const error = json?.error as { messages?: unknown; message?: unknown } | string | undefined;
  if (typeof error === "string") return error;
  if (Array.isArray(error?.messages)) return error.messages.map(String).join("; ");
  if (typeof error?.message === "string") return error.message;
  if (typeof json?.message === "string") return json.message;
  return `HTTP ${status}`;
}

const STATES: readonly DeliveryState[] = ["pending", "sent", "delivered", "read", "failed"];

export class QontakWhatsAppSender implements MessageSender {
  readonly channels: readonly MessageChannel[] = ["whatsapp"];
  readonly statusChannels: readonly MessageChannel[] = ["whatsapp"];

  constructor(
    private readonly config: QontakConfig,
    private readonly transport: HttpTransport = fetchTransport(),
  ) {}

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.config.accessToken}`, "content-type": "application/json", accept: "application/json" };
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (message.channel !== "whatsapp") throw new ProviderError("The Qontak sender only sends WhatsApp messages.", false);
    const secrets = [this.config.accessToken, message.otp?.code ?? ""];
    const request: HttpRequest = {
      method: "POST",
      url: `${this.config.baseUrl}/broadcasts/whatsapp/direct`,
      headers: this.headers(),
      body: JSON.stringify(qontakPayload(message, this.config)),
    };
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`Qontak could not be reached: ${reason}`, secrets), true, providerLog("qontak", request, null, secrets, reason));
    }
    const log = providerLog("qontak", request, response, secrets);
    const json = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderError(scrubSecrets(`Qontak refused the message: ${qontakReason(json, response.status)}`, secrets), retryableStatus(response.status), log, response.status);
    }
    const data = json?.data as { id?: unknown } | undefined;
    if (json?.status !== "success" || typeof data?.id !== "string" || !data.id) {
      throw new ProviderError(scrubSecrets(`Qontak did not accept the message: ${qontakReason(json, response.status)}`, secrets), false, log, response.status);
    }
    // Qontak bills per conversation and does not report the price here, so no cost is recorded.
    return { providerMessageId: data.id, log };
  }

  async checkStatus(input: StatusQuery): Promise<DeliveryCheck | null> {
    if (input.channel !== "whatsapp" || input.provider !== "qontak") return null;
    const secrets = [this.config.accessToken];
    const request: HttpRequest = {
      method: "GET",
      url: `${this.config.baseUrl}/broadcasts/${encodeURIComponent(input.providerMessageId)}/whatsapp/log`,
      headers: this.headers(),
      body: null,
    };
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`Qontak could not be reached: ${reason}`, secrets), true, providerLog("qontak", request, null, secrets, reason));
    }
    const log = providerLog("qontak", request, response, secrets);
    const json = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderError(scrubSecrets(`Qontak refused the status request: ${qontakReason(json, response.status)}`, secrets), retryableStatus(response.status), log, response.status);
    }
    const entries = (Array.isArray(json?.data) ? json.data : []) as { status?: unknown; whatsapp_error_message?: unknown; created_at?: unknown }[];
    // A direct message has one log entry per attempt; the newest one is its state.
    const latest = [...entries].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
    const raw = typeof latest?.status === "string" ? latest.status.toLowerCase() : "pending";
    const status = (STATES as readonly string[]).includes(raw) ? (raw as DeliveryState) : "pending";
    const error = status === "failed" && typeof latest?.whatsapp_error_message === "string" ? scrubSecrets(latest.whatsapp_error_message, secrets) : null;
    return { status, error, log };
  }
}

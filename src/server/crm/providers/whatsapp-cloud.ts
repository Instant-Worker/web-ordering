import { ProviderError, type MessageChannel, type MessageSender, type OutgoingMessage, type SendResult } from "../sender";
import { fetchTransport, parseJson, providerLog, retryableStatus, scrubSecrets, type HttpRequest, type HttpResponse, type HttpTransport } from "./http";

/*
 * WhatsApp through Meta's WhatsApp Cloud API.
 *
 * ASSUMPTION (ADR-035): the provider is not chosen yet. The Cloud API is Meta's own hosted API, so
 * this adapter follows its public `POST /{phone-number-id}/messages` contract; the API version, the
 * template language and the verification template's name are settings, not guesses in code. If the
 * merchant picks a business solution provider instead, only this file changes.
 */

export interface WhatsAppCloudConfig {
  accessToken: string;
  phoneNumberId: string;
  /** Graph API version, such as "v21.0". */
  apiVersion: string;
  baseUrl: string;
  /** Language of the registered templates, such as "id". */
  languageCode: string;
  /** Authentication template registered with Meta for verification codes; without it codes cannot be sent. */
  otpTemplate: string | null;
}

export const WHATSAPP_CLOUD_DEFAULTS = { apiVersion: "v21.0", baseUrl: "https://graph.facebook.com", languageCode: "id" } as const;

/** Reads the settings; null when the access token or phone number id is missing. */
export function whatsAppCloudConfig(env: Record<string, string | undefined>): WhatsAppCloudConfig | null {
  const accessToken = env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_CLOUD_PHONE_NUMBER_ID?.trim();
  if (!accessToken || !phoneNumberId) return null;
  return {
    accessToken,
    phoneNumberId,
    apiVersion: env.WHATSAPP_CLOUD_API_VERSION?.trim() || WHATSAPP_CLOUD_DEFAULTS.apiVersion,
    baseUrl: (env.WHATSAPP_CLOUD_BASE_URL?.trim() || WHATSAPP_CLOUD_DEFAULTS.baseUrl).replace(/\/+$/, ""),
    languageCode: env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || WHATSAPP_CLOUD_DEFAULTS.languageCode,
    otpTemplate: env.CRM_WHATSAPP_OTP_TEMPLATE?.trim() || null,
  };
}

/** The JSON body for one message. Exported for tests. */
export function whatsAppPayload(message: OutgoingMessage, config: Pick<WhatsAppCloudConfig, "languageCode" | "otpTemplate">): Record<string, unknown> {
  // The Cloud API takes the number with its country code and no "+".
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to: message.to.replace(/^\+/, "") };
  if (message.otp) {
    if (!config.otpTemplate) throw new ProviderError("No WhatsApp verification template is configured (CRM_WHATSAPP_OTP_TEMPLATE).", false);
    // An authentication template takes the code in its body and again in its copy-code button.
    return {
      ...base,
      type: "template",
      template: {
        name: config.otpTemplate,
        language: { code: config.languageCode },
        components: [
          { type: "body", parameters: [{ type: "text", text: message.otp.code }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: message.otp.code }] },
        ],
      },
    };
  }
  if (message.providerTemplateName) {
    // CRM's {{variables}} become the template's named parameters, so the template registered with
    // Meta uses the same names ({{nama}}, {{kode_voucher}} ...).
    const parameters = Object.entries(message.variables ?? {}).map(([name, text]) => ({ type: "text", parameter_name: name, text }));
    return {
      ...base,
      type: "template",
      template: {
        name: message.providerTemplateName,
        language: { code: config.languageCode },
        ...(parameters.length ? { components: [{ type: "body", parameters }] } : {}),
      },
    };
  }
  // Free text reaches a customer only inside the 24-hour window after they wrote to the business;
  // outside it Meta refuses it, and the message fails with Meta's reason.
  return { ...base, type: "text", text: { body: message.body, preview_url: false } };
}

export class WhatsAppCloudSender implements MessageSender {
  readonly channels: readonly MessageChannel[] = ["whatsapp"];

  constructor(
    private readonly config: WhatsAppCloudConfig,
    private readonly transport: HttpTransport = fetchTransport(),
  ) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (message.channel !== "whatsapp") throw new ProviderError("The WhatsApp sender only sends WhatsApp messages.", false);
    const secrets = [this.config.accessToken, message.otp?.code ?? ""];
    const request: HttpRequest = {
      method: "POST",
      url: `${this.config.baseUrl}/${this.config.apiVersion}/${encodeURIComponent(this.config.phoneNumberId)}/messages`,
      headers: { authorization: `Bearer ${this.config.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(whatsAppPayload(message, this.config)),
    };
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`WhatsApp could not be reached: ${reason}`, secrets), true, providerLog("whatsapp_cloud", request, null, secrets, reason));
    }
    const log = providerLog("whatsapp_cloud", request, response, secrets);
    const json = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      const error = json?.error as { message?: unknown; code?: unknown } | undefined;
      const detail = typeof error?.message === "string" ? error.message : `HTTP ${response.status}`;
      throw new ProviderError(scrubSecrets(`WhatsApp refused the message: ${detail}`, secrets), retryableStatus(response.status), log, response.status);
    }
    const id = (json?.messages as { id?: unknown }[] | undefined)?.[0]?.id;
    if (typeof id !== "string" || !id) throw new ProviderError("WhatsApp answered without a message id.", false, log, response.status);
    // Meta bills per conversation and does not report the price on send, so no cost is recorded here.
    return { providerMessageId: id, log };
  }
}

import { ProviderError, type MessageChannel, type MessageSender, type OutgoingMessage, type SendResult } from "../sender";
import { fetchTransport, parseJson, providerLog, retryableStatus, scrubSecrets, type HttpRequest, type HttpResponse, type HttpTransport } from "./http";

/*
 * Email through Resend's HTTPS API (`POST /emails`).
 *
 * ASSUMPTION (ADR-035): the email provider is not chosen yet. Resend was picked as a widely used API
 * that needs no SMTP and takes an idempotency key; the sender address must be on a domain verified
 * with the provider. Another HTTPS provider means a new file beside this one.
 */

export interface ResendConfig {
  apiKey: string;
  /** "Name <address>" on a verified domain. */
  from: string;
  replyTo: string | null;
  baseUrl: string;
}

export const RESEND_DEFAULT_BASE_URL = "https://api.resend.com";

/** Reads the settings; null when the API key or the sender address is missing. */
export function resendConfig(env: Record<string, string | undefined>): ResendConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.CRM_EMAIL_FROM?.trim();
  if (!apiKey || !from) return null;
  return {
    apiKey,
    from,
    replyTo: env.CRM_EMAIL_REPLY_TO?.trim() || null,
    baseUrl: (env.RESEND_BASE_URL?.trim() || RESEND_DEFAULT_BASE_URL).replace(/\/+$/, ""),
  };
}

/** The JSON body for one email. Exported for tests. */
export function resendPayload(message: OutgoingMessage, config: Pick<ResendConfig, "from" | "replyTo">): Record<string, unknown> {
  return {
    from: config.from,
    to: [message.to],
    subject: message.subject ?? "",
    text: message.body,
    ...(config.replyTo ? { reply_to: config.replyTo } : {}),
  };
}

export class ResendEmailSender implements MessageSender {
  readonly channels: readonly MessageChannel[] = ["email"];

  constructor(
    private readonly config: ResendConfig,
    private readonly transport: HttpTransport = fetchTransport(),
  ) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (message.channel !== "email") throw new ProviderError("The email sender only sends email.", false);
    if (message.otp) throw new ProviderError("Verification codes are sent by WhatsApp only.", false);
    if (!message.subject) throw new ProviderError("An email needs a subject.", false);
    const secrets = [this.config.apiKey];
    const request: HttpRequest = {
      method: "POST",
      url: `${this.config.baseUrl}/emails`,
      // The message id makes a resend after a lost answer return the first email instead of a second one.
      headers: { authorization: `Bearer ${this.config.apiKey}`, "content-type": "application/json", "idempotency-key": message.id },
      body: JSON.stringify(resendPayload(message, this.config)),
    };
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`Email provider could not be reached: ${reason}`, secrets), true, providerLog("resend", request, null, secrets, reason));
    }
    const log = providerLog("resend", request, response, secrets);
    const json = parseJson(response.body);
    if (response.status < 200 || response.status >= 300) {
      const detail = typeof json?.message === "string" ? json.message : `HTTP ${response.status}`;
      throw new ProviderError(scrubSecrets(`Email provider refused the message: ${detail}`, secrets), retryableStatus(response.status), log, response.status);
    }
    const id = json?.id;
    if (typeof id !== "string" || !id) throw new ProviderError("Email provider answered without an id.", false, log, response.status);
    return { providerMessageId: id, log };
  }
}

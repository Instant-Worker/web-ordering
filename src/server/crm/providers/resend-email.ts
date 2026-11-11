import { OTP_TTL_SECONDS } from "../guest";
import { fromHeader, headerSafe, parseMailbox } from "../email-envelope";
import { ProviderError, ProviderNotConfigured, type MessageChannel, type MessageSender, type OutgoingMessage, type SendResult } from "../sender";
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

const RESEND_DEFAULT_BASE_URL = "https://api.resend.com";

/**
 * Reads the settings; null when the API key or the sender address is missing, or when the sender or
 * reply-to address is not one valid address (#535): email then stays off instead of failing per message.
 */
export function resendConfig(env: Record<string, string | undefined>): ResendConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.CRM_EMAIL_FROM?.trim();
  if (!apiKey || !from || !parseMailbox(from)) return null;
  const replyTo = env.CRM_EMAIL_REPLY_TO?.trim() || null;
  if (replyTo && !parseMailbox(replyTo)) return null;
  return {
    apiKey,
    from,
    replyTo,
    baseUrl: (env.RESEND_BASE_URL?.trim() || RESEND_DEFAULT_BASE_URL).replace(/\/+$/, ""),
  };
}

/** The verification code by email: the same code, lifetime and warning as the WhatsApp message (`otpText`). */
export function emailOtpText(code: string, senderName?: string | null): string {
  const name = (senderName ?? "").replace(/\s+/g, " ").trim();
  const minutes = Math.round(OTP_TTL_SECONDS / 60);
  return `${code} adalah kode verifikasi ${name || "Anda"}. Berlaku ${minutes} menit. Jangan berikan kode ini ke siapa pun, termasuk staf kami.`;
}

/**
 * The JSON body for one email. Exported for tests. From is always CRM_EMAIL_FROM's address, so mail
 * leaves only from the domain verified with Resend; the merchant's name only replaces the display
 * name. Plain text only: there is no `html` until the designed layout lands, and that layout must
 * escape every value it shows.
 */
export function resendPayload(message: OutgoingMessage, config: Pick<ResendConfig, "from" | "replyTo">): Record<string, unknown> {
  const from = fromHeader(message.email?.fromName ?? null, config.from);
  if (parseMailbox(from)?.domain !== parseMailbox(config.from)?.domain) throw new Error("Alamat pengirim harus memakai domain CRM_EMAIL_FROM.");
  const headers = Object.fromEntries(Object.entries(message.email?.headers ?? {}).map(([name, value]) => [headerSafe(name), headerSafe(value)]));
  // Every email of Servana is Indonesian; say so in the header too, since Gmail guesses from short text (one exit for all of them).
  // The default is a constant, so it needs no headerSafe.
  if (!Object.keys(headers).some((name) => name.toLowerCase() === "content-language")) headers["Content-Language"] = "id";
  return {
    from,
    to: [message.to],
    subject: headerSafe(message.subject ?? ""),
    text: message.otp ? emailOtpText(message.otp.code, message.otp.senderName) : message.body,
    ...(message.email?.html ? { html: message.email.html } : {}),
    ...(config.replyTo ? { reply_to: config.replyTo } : {}),
    headers,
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
    if (message.otp?.counter) throw new ProviderError("The till's code is sent by WhatsApp only.", false);
    if (!message.subject) throw new ProviderError("An email needs a subject.", false);
    // A promo without its one-click unsubscribe waits in the queue until the links can be made (#535).
    if (message.purpose === "marketing" && !message.email?.headers["List-Unsubscribe"]) {
      throw new ProviderNotConfigured("Email promo menunggu tautan berhenti langganan: atur CRM_UNSUBSCRIBE_SECRET dan alamat https publik (SITE_URL).");
    }
    let body: string;
    try {
      body = JSON.stringify(resendPayload(message, this.config));
    } catch (error) {
      // A line break in the subject or a header, or a From off the verified domain: sending again cannot help.
      throw new ProviderError(error instanceof Error ? error.message : "Email could not be built.", false);
    }
    const secrets = [this.config.apiKey, message.otp?.code ?? ""];
    const request: HttpRequest = {
      method: "POST",
      url: `${this.config.baseUrl}/emails`,
      // The message id makes a resend after a lost answer return the first email instead of a second one.
      headers: { authorization: `Bearer ${this.config.apiKey}`, "content-type": "application/json", "idempotency-key": message.id },
      body,
    };
    // The audit log keeps the HTML's size, not the HTML: it is the same layout for every message (#539).
    const html = message.email?.html;
    const logged: HttpRequest = html ? { ...request, body: JSON.stringify({ ...JSON.parse(body), html: `[HTML, ${html.length} karakter]` }) } : request;
    let response: HttpResponse;
    try {
      response = await this.transport(request);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network error";
      throw new ProviderError(scrubSecrets(`Email provider could not be reached: ${reason}`, secrets), true, providerLog("resend", logged, null, secrets, reason));
    }
    const log = providerLog("resend", logged, response, secrets);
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

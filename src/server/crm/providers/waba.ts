import { ProviderError, ProviderNotConfigured, type MessageChannel, type MessageSender, type OutgoingMessage, type ProviderLog, type SendResult } from "../sender";
import { scrubSecrets } from "./http";

/*
 * WhatsApp Business Platform (the official API), behind the same MessageSender as OpenWA (ADR-116, issue #1317).
 * Outside the 24 hour window Meta delivers only templates it approved, so this sender never sends free text:
 * a message goes out as the template staff named for it, a verification code as the authentication template,
 * and anything without a template stays queued (ProviderNotConfigured) until one is set.
 *
 * Which business solution provider carries the call is the owner's choice and is not made yet, so there is
 * no real WabaProvider here: the interface is the seam a provider adapter fills, and FakeWabaProvider stands
 * in for it in tests and in development. A phone number that sends under this adapter is the one Meta
 * verified for the company; the merchant's own number is out of scope (ORD2-08).
 */

/** One template message, as a provider adapter takes it. `to` is E.164 with the plus. */
export interface WabaTemplateSend {
  to: string;
  template: string;
  language: string;
  /** The body parameters, in the template's numbered order. */
  params: readonly string[];
  /** The queue row id: a retry after a lost answer must not send twice. */
  idempotencyKey: string;
}

export interface WabaProvider {
  /** Handed to the provider; refusals are thrown as ProviderError (retryable or not). */
  sendTemplate(input: WabaTemplateSend): Promise<{ messageId: string }>;
}

export interface WabaConfig {
  otpTemplate: string;
  language: string;
}

type Env = Record<string, string | undefined>;

/** Whether the deployment asked for the official API (`WA_PROVIDER=official`); anything else keeps OpenWA. */
export function officialWhatsApp(env: Env): boolean {
  return env.WA_PROVIDER?.trim().toLowerCase() === "official";
}

/** The template settings, with the names Servana registers at Meta unless the deployment overrides them. */
export function wabaConfig(env: Env): WabaConfig {
  return { otpTemplate: env.WABA_OTP_TEMPLATE?.trim() || "servana_otp", language: env.WABA_LANGUAGE?.trim() || "id" };
}

let devFake: FakeWabaProvider | null = null;

/**
 * The provider for this deployment, or null while none is chosen. `WABA_PROVIDER=fake` selects the in-memory
 * one outside production; real names are added here when the owner picks a provider.
 */
export function wabaProvider(env: Env): WabaProvider | null {
  if (env.WABA_PROVIDER?.trim() === "fake" && env.NODE_ENV !== "production") return (devFake ??= new FakeWabaProvider());
  return null;
}

/** The template and parameters a message goes out as, or why it cannot. Exported for tests. */
export function wabaTemplateFor(message: OutgoingMessage, config: WabaConfig): { template: string; params: readonly string[] } {
  if (message.image) throw new ProviderNotConfigured("Gambar belum bisa dikirim lewat WhatsApp resmi; pakai template dengan gambar.");
  if (message.otp) {
    if (message.otp.counter) throw new ProviderNotConfigured("Kode Counter belum punya template WhatsApp resmi.");
    return { template: config.otpTemplate, params: [message.otp.code] };
  }
  const template = message.providerTemplateName?.trim();
  if (!template) throw new ProviderNotConfigured("Pesan ini belum punya template WhatsApp yang disetujui Meta.");
  return { template, params: message.providerVariables ?? Object.values(message.variables ?? {}) };
}

export class WabaWhatsAppSender implements MessageSender {
  readonly channels: readonly MessageChannel[] = ["whatsapp"];

  constructor(
    private readonly provider: WabaProvider,
    private readonly config: WabaConfig,
  ) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (message.channel !== "whatsapp") throw new ProviderError("The official WhatsApp sender only sends WhatsApp messages.", false);
    const { template, params } = wabaTemplateFor(message, this.config);
    const secrets = [message.otp?.code ?? ""];
    const sent = { to: message.to, template, language: this.config.language, params };
    // The audit log keeps what was asked, with the code replaced: it never reaches a log (ADR-035).
    const log = (response: ProviderLog["response"], error?: string): ProviderLog => ({
      provider: "waba",
      request: { method: "POST", url: "waba:template", headers: {}, body: { ...sent, params: message.otp ? ["[redacted]"] : params } },
      response,
      ...(error ? { error } : {}),
      at: new Date().toISOString(),
    });
    try {
      const { messageId } = await this.provider.sendTemplate({ ...sent, idempotencyKey: message.id });
      if (!messageId) throw new ProviderError("The WhatsApp provider did not return a message id.", false);
      return { providerMessageId: messageId, log: log({ status: 200, body: { messageId } }) };
    } catch (error) {
      const reason = scrubSecrets(error instanceof Error ? error.message : "provider error", secrets);
      if (error instanceof ProviderError) throw new ProviderError(reason, error.retryable, log(null, reason), error.status);
      throw new ProviderError(`The WhatsApp provider failed: ${reason}`, true, log(null, reason));
    }
  }
}

/** Records the templates it was asked to send. A repeated idempotency key returns the first answer without a second send. */
export class FakeWabaProvider implements WabaProvider {
  readonly sent: WabaTemplateSend[] = [];
  failNext: ProviderError | null = null;
  private readonly byKey = new Map<string, string>();

  async sendTemplate(input: WabaTemplateSend): Promise<{ messageId: string }> {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    const known = this.byKey.get(input.idempotencyKey);
    if (known) return { messageId: known };
    this.sent.push(input);
    const messageId = `waba-fake-${this.sent.length}`;
    this.byKey.set(input.idempotencyKey, messageId);
    return { messageId };
  }
}

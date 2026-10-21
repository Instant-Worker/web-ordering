/**
 * The door between CRM and the WhatsApp and email providers. CRM decides what to send and records it;
 * a MessageSender delivers it. Real adapters live in ./providers, the fake here serves tests and
 * development (ADR-035).
 */

export type MessageChannel = "whatsapp" | "email";

export interface OutgoingMessage {
  /** The crm_messages id, or the crm_phone_otps id for a code. Sent to the provider as the idempotency key where it takes one. */
  id: string;
  channel: MessageChannel;
  /** E.164 phone for WhatsApp, lowercased address for email. */
  to: string;
  subject: string | null;
  body: string;
  /**
   * The provider's own template for this CRM template, when staff set one. OpenWA needs none, so this is
   * null in practice; it stays optional so a row written under an approved-template provider still sends.
   */
  providerTemplateName?: string | null;
  /** The values the template's {{variables}} were filled with, for a provider template's parameters. */
  variables?: Readonly<Record<string, string>> | null;
  /** The variables, in order, that fill a numbered provider template's body parameters. */
  providerVariables?: readonly string[] | null;
  /** A phone verification code. Only a WhatsApp sender takes it; it never reaches a log. */
  otp?: { code: string; senderName?: string | null } | null;
  /** Whether the message is a promo; an email promo never leaves without its unsubscribe headers (#535). */
  purpose?: "transactional" | "marketing" | null;
  /**
   * Email only: the merchant's name for From, the headers the envelope adds (List-Unsubscribe), and the
   * branded HTML part sent beside the text (#539). Without html the email goes out as text only.
   */
  email?: { fromName: string | null; headers: Readonly<Record<string, string>>; html?: string | null } | null;
}

/** A provider call as it is kept for audit: secrets and codes already replaced. */
export interface ProviderLog {
  provider: string;
  request: { method: string; url: string; headers: Record<string, string>; body: unknown };
  response: { status: number; body: unknown } | null;
  error?: string;
  at: string;
}

export interface SendResult {
  providerMessageId: string;
  /** Provider charge in rupiah, when the provider reports it. */
  cost?: number;
  log?: ProviderLog;
}

/** Where a sent message stands at the provider. "pending" means the provider has not reported yet. */
export type DeliveryState = "pending" | "sent" | "delivered" | "read" | "failed";

export interface DeliveryCheck {
  status: DeliveryState;
  /** The provider's reason, for a failed message. */
  error?: string | null;
  log?: ProviderLog;
}

export interface StatusQuery {
  channel: MessageChannel;
  providerMessageId: string;
  /** The provider named in the message's log (`provider_log.provider`). */
  provider: string | null;
}

/** The only door to WhatsApp and email providers. A real adapter implements this; CRM never calls a provider itself. */
export interface MessageSender {
  /** The channels this sender delivers. Messages of other channels stay queued. */
  readonly channels: readonly MessageChannel[];
  send(message: OutgoingMessage): Promise<SendResult>;
  /** Channels whose delivery status is asked for after sending (a provider polled instead of calling back). */
  readonly statusChannels?: readonly MessageChannel[];
  /** The delivery status of a message this sender sent; null for a message another provider sent. */
  checkStatus?(input: StatusQuery): Promise<DeliveryCheck | null>;
}

/**
 * A provider refused or could not be reached. `retryable` is false when sending the same request again
 * cannot help (a bad number, a rejected template, wrong credentials), so the message fails at once.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly log?: ProviderLog,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/**
 * The message cannot be sent until staff finish setting it up, such as a WhatsApp template without the
 * provider's template id. The message stays queued with this reason and is tried again later; it
 * neither fails nor uses up an attempt.
 */
export class ProviderNotConfigured extends ProviderError {
  constructor(message: string) {
    super(message, false);
    this.name = "ProviderNotConfigured";
  }
}

/** Records messages in memory. Used in tests, and in development when no provider is configured. */
export class FakeMessageSender implements MessageSender {
  readonly channels: readonly MessageChannel[];
  readonly sent: OutgoingMessage[] = [];
  failNext = 0;
  private readonly logCodes: boolean;

  constructor(options: { channels?: readonly MessageChannel[]; logCodes?: boolean } = {}) {
    this.channels = options.channels ?? ["whatsapp", "email"];
    this.logCodes = options.logCodes ?? false;
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("Fake provider refused the message");
    }
    this.sent.push(message);
    // In development there is no phone to receive the code, so the fake prints it for the developer.
    if (message.otp && this.logCodes) console.info(`[fake whatsapp] verification code for ${message.to}: ${message.otp.code}`);
    return { providerMessageId: `fake-${message.id}`, cost: message.channel === "whatsapp" ? 350 : 0 };
  }
}

/** Sends each message through the sender configured for its channel. */
export class ChannelSender implements MessageSender {
  readonly channels: readonly MessageChannel[];

  readonly statusChannels: readonly MessageChannel[];

  constructor(private readonly byChannel: Partial<Record<MessageChannel, MessageSender>>) {
    this.channels = (Object.keys(byChannel) as MessageChannel[]).filter((channel) => byChannel[channel]);
    this.statusChannels = this.channels.filter((channel) => {
      const sender = byChannel[channel];
      return Boolean(sender?.checkStatus && sender.statusChannels?.includes(channel));
    });
  }

  send(message: OutgoingMessage): Promise<SendResult> {
    const sender = this.byChannel[message.channel];
    if (!sender) return Promise.reject(new ProviderError(`No sender for ${message.channel}`, false));
    return sender.send(message);
  }

  async checkStatus(input: StatusQuery): Promise<DeliveryCheck | null> {
    const sender = this.byChannel[input.channel];
    return sender?.checkStatus ? sender.checkStatus(input) : null;
  }
}

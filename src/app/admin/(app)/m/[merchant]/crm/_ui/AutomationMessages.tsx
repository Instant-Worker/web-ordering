import { Mail, MessageCircle } from "lucide-react";
import type { listAutomationMessages } from "@/server/crm/messaging";
import { CHANNEL_NAME } from "../_lib/campaign-status";
import { MESSAGE_STATUS, formatDateTime, suppressedReasonLabel } from "./format";

/** The channel a message went by, as an icon and its name: the word carries the meaning, the icon only helps the eye. */
export function ChannelTag({ channel }: { channel: string }) {
  const Icon = channel === "email" ? Mail : MessageCircle;
  return (
    <span className="crm-channel" data-channel={channel}>
      <Icon size={16} aria-hidden="true" focusable="false" />
      {CHANNEL_NAME[channel] ?? channel}
    </span>
  );
}

/** The channel column of a promo in the campaign history: one tag, or both for "WhatsApp dan email" (#540). */
export function CampaignChannels({ channel, both }: { channel: string; both: boolean }) {
  return (
    <span className="crm-channels">
      <span className="admin-visually-hidden">Kanal: </span>
      {both ? (
        <>
          <ChannelTag channel="whatsapp" />
          <ChannelTag channel="email" />
        </>
      ) : (
        <ChannelTag channel={channel} />
      )}
    </span>
  );
}

/**
 * "Pesan terkirim terakhir" on Pesan otomatis (#540): each automatic message with the channel it went by.
 * Read-only; the channel is what CRM recorded for the message, never a guess from the switch.
 */
export function AutomationMessages({ messages }: { messages: Awaited<ReturnType<typeof listAutomationMessages>> }) {
  if (messages.length === 0) return <p className="admin-muted">Belum ada pesan otomatis yang dikirim.</p>;
  return (
    <div className="crm-table-scroll" role="region" aria-label="Pesan otomatis terkirim terakhir" tabIndex={0}>
      <table className="crm-table">
        <caption className="admin-visually-hidden">Pesan otomatis terakhir: tanggal, nama pesan, penerima tersamarkan, kanal, dan status</caption>
        <thead>
          <tr>
            <th scope="col">Tanggal</th>
            <th scope="col">Pesan</th>
            <th scope="col">Penerima</th>
            <th scope="col">Kanal</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {messages.map((m) => {
            const status = MESSAGE_STATUS[m.status] ?? { label: m.status, tone: "" };
            return (
              <tr key={m.id}>
                <td>{formatDateTime(m.createdAt)}</td>
                <td>{m.automation}</td>
                <td>
                  {m.customer}
                  {m.address && <small className="admin-muted"> {m.address}</small>}
                </td>
                <td>
                  <ChannelTag channel={m.channel} />
                </td>
                <td>
                  <span className="crm-status" data-tone={status.tone}>
                    {status.label}
                  </span>
                  {m.suppressedReason && <small className="admin-muted"> {suppressedReasonLabel(m.suppressedReason)}</small>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

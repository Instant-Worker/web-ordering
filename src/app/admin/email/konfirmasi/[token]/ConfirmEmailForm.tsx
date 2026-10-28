"use client";

import { useActionState } from "react";
import { EMAIL_CONFIRM_HOURS } from "@/lib/crm/email-optin-text";
import { confirmEmail, type ConfirmFormState } from "./actions";

/** The page's sentence for each state of the link; `ready` is the one with the button. */
export function confirmLine(link: NonNullable<ConfirmFormState["link"]>, merchantName: string): string {
  switch (link.state) {
    case "ready":
      return link.wantsPromo
        ? `Tekan tombol di bawah untuk menghubungkan email ini ke poin kamu di ${merchantName}. Setelah itu kamu menerima promo dan kabar lewat email, dan bisa berhenti kapan saja.`
        : `Tekan tombol di bawah untuk menghubungkan email ini ke poin kamu di ${merchantName}. Kamu tidak akan menerima promo lewat email.`;
    case "confirmed":
      if (link.blocked === "bounced") return `Email terkonfirmasi. Alamat ini pernah menolak email kami, jadi ${merchantName} tidak mengirim email ke sini.`;
      if (link.blocked === "complaint") return `Email terkonfirmasi. Kamu pernah menandai email kami sebagai spam, jadi promo dari ${merchantName} tidak dikirim ke alamat ini.`;
      return link.wantsPromo
        ? `Email terkonfirmasi. Promo dan kabar dari ${merchantName} akan dikirim ke email ini. Setiap email promo punya tautan untuk berhenti.`
        : `Email terkonfirmasi dan terhubung ke poin kamu di ${merchantName}.`;
    case "expired":
      return `Tautan sudah lewat ${EMAIL_CONFIRM_HOURS} jam. Buka Poin saya untuk minta tautan baru.`;
    case "replaced":
      return "Ada tautan yang lebih baru untuk email ini. Buka tautan di email konfirmasi terbaru.";
    case "address_taken":
      return `Email ini sudah terhubung ke akun lain di ${merchantName}, jadi tidak ditambahkan. Pakai email lain di Poin saya.`;
    default:
      return "Tautan ini rusak atau datanya sudah dihapus.";
  }
}

/** Opening the page changes nothing (link scanners open every link); the button confirms. */
export function ConfirmEmailForm({
  token,
  merchantName,
  orderHref = null,
  initial,
}: {
  token: string;
  merchantName: string;
  /** The merchant's ordering page, where Poin saya is (#660); shown once there is nothing to press here. */
  orderHref?: string | null;
  initial: NonNullable<ConfirmFormState["link"]>;
}) {
  const [state, action, pending] = useActionState(confirmEmail.bind(null, token), { link: initial });
  const link = state.link ?? initial;
  return (
    <form action={action} style={{ display: "grid", gap: 10 }} aria-busy={pending}>
      <p role="status" className="admin-muted">
        {confirmLine(link, merchantName)}
      </p>
      {link.state === "ready" && (
        <button type="submit" className="admin-button" disabled={pending}>
          Konfirmasi email
        </button>
      )}
      {link.state !== "ready" && orderHref && (
        <a className="admin-button" href={orderHref} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", textAlign: "center", padding: "10px 18px", textDecoration: "none" }}>
          Buka Poin saya di {merchantName}
        </a>
      )}
      {state.error && (
        <p className="admin-error" role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

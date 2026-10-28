/*
 * The promo box under the email field in "Poin saya" (#630, PM CRM decision 2). The version is stored
 * with every request (crm_email_optins.text_version), so a consent can be traced to the words the guest
 * saw. Change the version whenever either sentence changes.
 */
export const EMAIL_PROMO_TEXT_VERSION = "2026-10-28";

export const EMAIL_PROMO_CONSENT = {
  id: "Kirim promo dan kabar ke email ini (boleh berhenti kapan saja)",
  en: "Send promos and news to this email (you can stop any time)",
};

/** How long the link in the confirmation email works. */
export const EMAIL_CONFIRM_HOURS = 48;

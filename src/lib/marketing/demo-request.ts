/**
 * The demo request a visitor sends from the public site. There is no lead database yet: the form
 * opens WhatsApp or the mail app with the request written out, addressed to the sales contact set in
 * SERVANA_SALES_WHATSAPP and SERVANA_SALES_EMAIL.
 */

export interface DemoRequest {
  name: string;
  restaurant: string;
  city: string;
  outlets: string;
  interests: string[];
  pos: string;
  message: string;
}

export interface SalesContact {
  /** International digits only, e.g. 62812…, for wa.me. */
  whatsapp: string | null;
  email: string | null;
}

/** Reads the sales contact from the environment, dropping values that can't be used. */
export function readSalesContact(env: Record<string, string | undefined> = process.env): SalesContact {
  const digits = (env.SERVANA_SALES_WHATSAPP ?? "").replace(/\D/g, "");
  const whatsapp = /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
  const rawEmail = (env.SERVANA_SALES_EMAIL ?? "").trim();
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : null;
  return { whatsapp, email };
}

/** Trims every field and caps its length, so a pasted essay can't produce an unusable link. */
export function cleanDemoRequest(input: DemoRequest): DemoRequest {
  const clip = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);
  return {
    name: clip(input.name, 80),
    restaurant: clip(input.restaurant, 120),
    city: clip(input.city, 80),
    outlets: clip(input.outlets, 40),
    interests: input.interests.map((interest) => clip(interest, 40)).filter(Boolean).slice(0, 5),
    pos: clip(input.pos, 80),
    message: input.message.trim().slice(0, 1000),
  };
}

export function isDemoRequestComplete(request: DemoRequest) {
  return Boolean(request.name && request.restaurant && request.city);
}

export interface DemoLabels {
  intro: string;
  name: string;
  restaurant: string;
  city: string;
  outlets: string;
  interest: string;
  pos: string;
  message: string;
}

/** The request as plain lines, one field per line, skipping fields left empty. */
export function demoRequestText(request: DemoRequest, labels: DemoLabels): string {
  const lines: [string, string][] = [
    [labels.name, request.name],
    [labels.restaurant, request.restaurant],
    [labels.city, request.city],
    [labels.outlets, request.outlets],
    [labels.interest, request.interests.join(", ")],
    [labels.pos, request.pos],
    [labels.message, request.message],
  ];
  return [labels.intro, "", ...lines.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`)].join("\n");
}

export function whatsappLink(number: string, text: string) {
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

export function mailtoLink(email: string, subject: string, text: string) {
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

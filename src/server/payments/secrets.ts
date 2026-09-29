import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/*
 * Gateway secrets at rest (ADR-034). A merchant's Midtrans server key is encrypted with AES-256-GCM
 * under PAYMENT_SECRETS_KEY (32 random bytes, base64) before it reaches the database. The integration
 * id is the additional authenticated data, so a ciphertext copied onto another merchant's integration
 * fails to decrypt. Stored as "v1.<iv>.<tag>.<ciphertext>", each part base64url.
 */

export class SecretsKeyError extends Error {}

const VERSION = "v1";

function secretsKey(env: Record<string, string | undefined>): Buffer {
  const raw = env.PAYMENT_SECRETS_KEY?.trim();
  if (!raw) throw new SecretsKeyError("PAYMENT_SECRETS_KEY is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new SecretsKeyError("PAYMENT_SECRETS_KEY must be 32 bytes, base64-encoded");
  return key;
}

/** Whether secrets can be stored and read on this server. */
export function secretsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  try {
    secretsKey(env);
    return true;
  } catch {
    return false;
  }
}

export function encryptSecret(plain: string, boundTo: string, env: Record<string, string | undefined> = process.env): string {
  const key = secretsKey(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(boundTo, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

export function decryptSecret(stored: string, boundTo: string, env: Record<string, string | undefined> = process.env): string {
  const [version, iv, tag, ciphertext] = stored.split(".");
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) throw new SecretsKeyError("stored secret has an unknown format");
  const decipher = createDecipheriv("aes-256-gcm", secretsKey(env), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(boundTo, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  try {
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // A wrong key, a changed ciphertext or one moved to another integration.
    throw new SecretsKeyError("stored secret could not be decrypted");
  }
}

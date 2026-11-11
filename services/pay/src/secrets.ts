import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** The 32-byte key (base64) that encrypts signing secrets at rest. Absent: subscriptions cannot be created. */
export function parseSecretsKey(value: string | undefined): Buffer | undefined {
  if (!value) return undefined;
  const key = Buffer.from(value, "base64");
  if (key.length !== 32)
    throw new Error("PAY_SECRETS_KEY must be 32 bytes, base64");
  return key;
}

const VERSION = 1;

/** `[version][iv 12][tag 16][ciphertext]`: the version byte leaves room to rotate the key later. */
export function encryptSecret(key: Buffer, plain: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function decryptSecret(key: Buffer, blob: Buffer): string {
  if (blob[0] !== VERSION) throw new Error("Unknown secret version");
  const decipher = createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
  decipher.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([
    decipher.update(blob.subarray(29)),
    decipher.final(),
  ]).toString("utf8");
}

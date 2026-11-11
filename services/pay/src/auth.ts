import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, scrypt, sign, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import { promisify } from "node:util";
import { ApiError } from "./errors.ts";

const scryptAsync = promisify(scrypt) as (secret: string, salt: Buffer, keylen: number) => Promise<Buffer>;

/** `scrypt$<salt>$<hash>`: the only form a client secret is stored in. */
export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await scryptAsync(secret, salt, 32)).toString("hex")}`;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = await scryptAsync(secret, Buffer.from(salt, "hex"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export interface TokenKeys {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

/** From a PEM (PAY_JWT_PRIVATE_KEY) or, when there is none, a fresh key that lasts until restart. */
export function loadKeys(pem?: string): TokenKeys {
  if (pem) {
    const privateKey = createPrivateKey(pem);
    return { privateKey, publicKey: createPublicKey(privateKey) };
  }
  return generateKeyPairSync("ec", { namedCurve: "P-256" });
}

export interface AuthClaims {
  /** client id */
  sub: string;
  /** merchants this client may touch */
  merchants: string[];
  iat: number;
  exp: number;
}

const TOKEN_SECONDS = 600;
const b64 = (v: Buffer | string) => Buffer.from(v).toString("base64url");

/** An ES256 JWT, 10 minutes, with the client and the merchants it is granted. */
export function signToken(keys: TokenKeys, clientId: string, merchants: string[], now: Date): { token: string; expiresIn: number } {
  const iat = Math.floor(now.getTime() / 1000);
  const claims: AuthClaims = { sub: clientId, merchants, iat, exp: iat + TOKEN_SECONDS };
  const body = `${b64(JSON.stringify({ alg: "ES256", typ: "JWT" }))}.${b64(JSON.stringify(claims))}`;
  const signature = sign("sha256", Buffer.from(body), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return { token: `${body}.${b64(signature)}`, expiresIn: TOKEN_SECONDS };
}

function verifySigned(keys: TokenKeys, token: string, now: Date, typ: "JWT" | "ticket"): AuthClaims & { jti?: string } {
  const unauthorized = () => new ApiError(401, "unauthorized", "Missing or invalid token");
  const parts = token.split(".");
  if (parts.length !== 3) throw unauthorized();
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: string; typ?: string };
    if (header.alg !== "ES256" || header.typ !== typ) throw unauthorized();
    const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
    if (!ok) throw unauthorized();
    const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as AuthClaims & { jti?: string };
    if (typeof claims.sub !== "string" || !Array.isArray(claims.merchants) || typeof claims.exp !== "number") throw unauthorized();
    if (claims.exp * 1000 <= now.getTime()) throw unauthorized();
    return claims;
  } catch (error) {
    throw error instanceof ApiError ? error : unauthorized();
  }
}

export const verifyToken = (keys: TokenKeys, token: string, now: Date): AuthClaims => verifySigned(keys, token, now, "JWT");

const TICKET_SECONDS = 60;

/** A one-use stream ticket (PRD 11.2): the client's grants for 60 seconds, so the bearer token stays out of the URL. */
export function signTicket(keys: TokenKeys, claims: AuthClaims, now: Date): { ticket: string; expiresIn: number } {
  const iat = Math.floor(now.getTime() / 1000);
  const body = `${b64(JSON.stringify({ alg: "ES256", typ: "ticket" }))}.${b64(JSON.stringify({ sub: claims.sub, merchants: claims.merchants, iat, exp: iat + TICKET_SECONDS, jti: randomBytes(16).toString("hex") }))}`;
  const signature = sign("sha256", Buffer.from(body), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return { ticket: `${body}.${b64(signature)}`, expiresIn: TICKET_SECONDS };
}

export function verifyTicket(keys: TokenKeys, ticket: string, now: Date): AuthClaims & { jti: string } {
  const claims = verifySigned(keys, ticket, now, "ticket");
  if (typeof claims.jti !== "string") throw new ApiError(401, "unauthorized", "Missing or invalid token");
  return claims as AuthClaims & { jti: string };
}

/** A client may only touch a merchant it was granted. */
export function assertMerchant(claims: AuthClaims, merchantId: string): void {
  if (!claims.merchants.includes(merchantId)) throw new ApiError(403, "merchant_not_granted", "This client has no access to that merchant");
}

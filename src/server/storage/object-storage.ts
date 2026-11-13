import "server-only";
import { AwsClient } from "aws4fetch";

/**
 * Where uploaded files live. Code outside this folder only sees this interface, so moving from
 * MinIO to R2 or S3 is a configuration change (ADR-013).
 */
export interface ObjectStorage {
  put(key: string, body: Uint8Array<ArrayBuffer>, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Reads a file with the server's own credentials, for the /media route that serves a bucket
   * without anonymous reads (Garage). Null when the file does not exist.
   */
  read(key: string, headers?: HeadersInit): Promise<Response | null>;
  /** The public URL guests load the file from. */
  publicUrl(key: string): string;
  /** The key for a URL this storage produced, or null for any other URL. */
  keyFromUrl(url: string): string | null;
}

export class StorageError extends Error {}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Base URL guests read from, e.g. https://files.example.com/servana. No trailing slash needed. */
  publicBaseUrl: string;
}

const STORAGE_TIMEOUT_MS = 30_000;
const trimSlash = (value: string) => value.replace(/\/+$/, "");
const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

/** An S3-compatible bucket (MinIO, R2, S3), addressed path-style so MinIO needs no DNS setup. */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: AwsClient;
  private readonly bucketUrl: string;
  private readonly publicBase: string;

  constructor(config: S3StorageConfig) {
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      region: config.region,
      service: "s3",
    });
    this.bucketUrl = `${trimSlash(config.endpoint)}/${encodeURIComponent(config.bucket)}`;
    this.publicBase = trimSlash(config.publicBaseUrl);
  }

  /**
   * Signs and sends one request; an unreachable server is a StorageError like a refused request. A storage server
   * that never answers must not hold a request (or a tick) for ever: the time limit covers the whole call for a write,
   * but only the wait for the response headers for a read, because a read's body is streamed to a guest and a slow
   * download must not be cut off.
   */
  private async send(key: string, init: RequestInit, limit: "whole-call" | "headers" = "whole-call"): Promise<Response> {
    const url = `${this.bucketUrl}/${encodeKey(key)}`;
    try {
      if (limit === "whole-call") return await this.client.fetch(url, { ...init, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), STORAGE_TIMEOUT_MS);
      try {
        return await this.client.fetch(url, { ...init, signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      throw new StorageError(`Storage unreachable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async put(key: string, body: Uint8Array<ArrayBuffer>, contentType: string): Promise<void> {
    const response = await this.send(key, {
      method: "PUT",
      body,
      headers: {
        "content-type": contentType,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
    if (!response.ok) throw new StorageError(`Upload failed with HTTP ${response.status}`);
  }

  async delete(key: string): Promise<void> {
    const response = await this.send(key, { method: "DELETE" });
    // S3 answers 204 for a delete, including a key that was already gone.
    if (!response.ok && response.status !== 404) throw new StorageError(`Delete failed with HTTP ${response.status}`);
  }

  async read(key: string, headers?: HeadersInit): Promise<Response | null> {
    const response = await this.send(key, { method: "GET", headers }, "headers");
    if (response.status === 404) return null;
    if (!response.ok && response.status !== 304) throw new StorageError(`Read failed with HTTP ${response.status}`);
    return response;
  }

  publicUrl(key: string): string {
    return `${this.publicBase}/${encodeKey(key)}`;
  }

  keyFromUrl(url: string): string | null {
    const prefix = `${this.publicBase}/`;
    if (!url.startsWith(prefix)) return null;
    try {
      return url.slice(prefix.length).split("/").map(decodeURIComponent).join("/");
    } catch {
      return null;
    }
  }
}

/** Reads the storage settings; returns null when any is missing, which turns photo upload off. */
export function readS3Config(env: NodeJS.ProcessEnv = process.env): S3StorageConfig | null {
  const endpoint = env.STORAGE_S3_ENDPOINT?.trim();
  const bucket = env.STORAGE_S3_BUCKET?.trim();
  const accessKeyId = env.STORAGE_S3_ACCESS_KEY?.trim();
  const secretAccessKey = env.STORAGE_S3_SECRET_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region: env.STORAGE_S3_REGION?.trim() || "us-east-1",
    publicBaseUrl: env.STORAGE_PUBLIC_BASE_URL?.trim() || `${trimSlash(endpoint)}/${bucket}`,
  };
}

let cached: ObjectStorage | null | undefined;

/** The configured storage, or null when photo upload is not set up on this server. */
export function getObjectStorage(): ObjectStorage | null {
  if (cached === undefined) {
    const config = readS3Config();
    cached = config ? new S3ObjectStorage(config) : null;
  }
  return cached;
}

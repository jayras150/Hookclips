/**
 * S3-compatible object storage client.
 *
 * Uses `crypto.subtle` (available in Node with no imports) so there is no SDK
 * dependency. Two signing modes matter to this pipeline:
 *
 *   1. Server-side calls (putObject, getObject, presigned PUT for uploads) —
 *      the backend holds the long-lived key.
 *   2. Presigned URLs handed to the GPU worker — short-lived and scoped to a
 *      single object, so an instance that outlives its job cannot read or write
 *      anything else, and a leaked URL expires within the hour.
 *
 * `pathStyle` defaults to true because most S3-compatible providers (MinIO,
 * Backblaze B2, Cloudflare R2, Wasabi) require it.
 */

import { createHash, createHmac } from "node:crypto";
import { assertKeyOwnedBy, type JobId, type UserId } from "./types.ts";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const UNSIGNED = "UNSIGNED-PAYLOAD";

export interface StorageOptions {
  endpoint?: string;
  bucket?: string;
  accessKey?: string;
  secretKey?: string;
  region?: string;
  pathStyle?: boolean;
  transport?: HttpTransport;
  now?: () => Date;
}

export type HttpTransport = (
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: Uint8Array,
) => Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>;

export class StorageError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "StorageError";
    this.status = status;
  }
}

export class StorageClient {
  private readonly endpoint: string;
  private readonly bucket: string;
  private readonly accessKey: string;
  private readonly secretKey: string;
  private readonly region: string;
  private readonly pathStyle: boolean;
  private readonly transport: HttpTransport;
  private readonly now: () => Date;

  constructor(opts: StorageOptions = {}) {
    const endpoint = opts.endpoint ?? process.env.S3_ENDPOINT ?? "[S3_ENDPOINT]";
    this.endpoint = endpoint.replace(/\/+$/, "");
    this.bucket = opts.bucket ?? process.env.S3_BUCKET ?? "[S3_BUCKET]";
    this.accessKey = opts.accessKey ?? process.env.S3_ACCESS_KEY ?? "[S3_ACCESS_KEY]";
    this.secretKey = opts.secretKey ?? process.env.S3_SECRET_KEY ?? "[S3_SECRET_KEY]";
    this.region = opts.region ?? process.env.S3_REGION ?? "auto";
    this.pathStyle = opts.pathStyle ?? process.env.S3_PATH_STYLE !== "false";
    this.now = opts.now ?? (() => new Date());

    this.transport =
      opts.transport ??
      (async (method, url, headers, body) => {
        const res = await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : new Uint8Array(body),
        });
        const buf = new Uint8Array(await res.arrayBuffer());
        const out: Record<string, string> = {};
        res.headers.forEach((v, k) => {
          out[k.toLowerCase()] = v;
        });
        return { status: res.status, headers: out, body: buf };
      });
  }

  /**
   * A placeholder left in the environment is a configuration mistake, not an
   * internal fault. Without this check the first `new URL("[S3_ENDPOINT]")`
   * surfaces as an opaque `internal_error` and the operator never learns which
   * setting is wrong - the same failure the startup banner reports honestly.
   */
  missingConfig(): string[] {
    const missing: string[] = [];
    const placeholder = (v: string) => v.startsWith("[") && v.endsWith("]");
    try {
      const url = new URL(this.endpoint);
      if (url.protocol !== "http:" && url.protocol !== "https:") missing.push("S3_ENDPOINT");
    } catch {
      missing.push("S3_ENDPOINT");
    }
    if (!this.bucket || placeholder(this.bucket)) missing.push("S3_BUCKET");
    if (placeholder(this.accessKey)) missing.push("S3_ACCESS_KEY");
    if (placeholder(this.secretKey)) missing.push("S3_SECRET_KEY");
    return missing;
  }

  /** Throws a 500 with the setting named, or returns quietly when configured. */
  assertConfigured(): void {
    const missing = this.missingConfig();
    if (missing.length === 0) return;
    throw new StorageError(
      `storage is not configured: set ${missing.join(", ")} (see .env.example)`,
      500,
    );
  }

  // -------------------------------------------------------------------------
  // URL + signing primitives
  // -------------------------------------------------------------------------

  private host(): string {
    return new URL(this.endpoint).host;
  }

  private objectUrl(key: string): string {
    const encoded = key
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/");
    return this.pathStyle
      ? `${this.endpoint}/${this.bucket}/${encoded}`
      : `${new URL(this.endpoint).protocol}//${this.bucket}.${this.host()}/${encoded}`;
  }

  private amzDate(d: Date): { full: string; short: string } {
    const iso = d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    return { full: iso, short: iso.slice(0, 8) };
  }

  private signingKey(short: string): Buffer {
    const k0 = createHmac("sha256", `AWS4${this.secretKey}`).update(short).digest();
    const k1 = createHmac("sha256", k0).update(this.region).digest();
    const k2 = createHmac("sha256", k1).update("s3").digest();
    return createHmac("sha256", k2).update("aws4_request").digest();
  }

  private sign(req: {
    method: string;
    key: string;
    headers: Record<string, string>;
    payloadHash: string;
    at: Date;
  }): Record<string, string> {
    const { full, short } = this.amzDate(req.at);
    const headers: Record<string, string> = {
      ...req.headers,
      host: this.host(),
      "x-amz-content-sha256": req.payloadHash,
      "x-amz-date": full,
    };

    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${String(headers[k] ?? headers[k.toLowerCase()] ?? "").trim()}\n`)
      .join("");
    const signedHeaders = sortedKeys.join(";");

    const canonicalRequest = [
      req.method,
      `/${this.bucket}/${req.key.split("/").map(encodeURIComponent).join("/")}`,
      "", // all our requests are unsigned-payload + no query
      canonicalHeaders,
      signedHeaders,
      req.payloadHash,
    ].join("\n");

    const scope = `${short}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      full,
      scope,
      createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");

    const signature = createHmac("sha256", this.signingKey(short)).update(stringToSign).digest("hex");
    headers.Authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return headers;
  }

  /**
   * Presign a URL the GPU worker can use without any credentials. Query-string
   * SigV4 puts the signature in the URL, so the instance needs nothing but the
   * link itself.
   */
  presign(method: "GET" | "PUT" | "DELETE", key: string, expiresSeconds = 3600): string {
    const at = this.now();
    const { full, short } = this.amzDate(at);
    const scope = `${short}/${this.region}/s3/aws4_request`;

    const canonicalUri = `/${this.bucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
    const query: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${this.accessKey}/${scope}`,
      "X-Amz-Date": full,
      "X-Amz-Expires": String(Math.min(Math.max(expiresSeconds, 1), 604800)),
      "X-Amz-SignedHeaders": "host",
    };
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`)
      .join("&");

    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      `host:${this.host()}\n`,
      "host",
      UNSIGNED,
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256",
      full,
      scope,
      createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");

    const signature = createHmac("sha256", this.signingKey(short)).update(stringToSign).digest("hex");
    const base = this.objectUrl(key).split("?")[0];
    return `${base}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  // -------------------------------------------------------------------------
  // Operations
  // -------------------------------------------------------------------------

  async putObject(key: string, body: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
    const payloadHash = createHash("sha256").update(body).digest("hex");
    const headers = this.sign({
      method: "PUT",
      key,
      headers: { "content-type": contentType, "content-length": String(body.byteLength) },
      payloadHash,
      at: this.now(),
    });
    const res = await this.transport("PUT", this.objectUrl(key), headers, body);
    if (res.status < 200 || res.status >= 300) {
      throw new StorageError(`put ${key} failed: ${res.status}`, res.status);
    }
  }

  async putText(key: string, text: string, contentType = "text/plain; charset=utf-8"): Promise<void> {
    await this.putObject(key, new TextEncoder().encode(text), contentType);
  }

  async getObject(key: string): Promise<Uint8Array> {
    const headers = this.sign({
      method: "GET",
      key,
      headers: {},
      payloadHash: EMPTY_SHA256,
      at: this.now(),
    });
    const res = await this.transport("GET", this.objectUrl(key), headers);
    if (res.status !== 200) throw new StorageError(`get ${key} failed: ${res.status}`, res.status);
    return res.body;
  }

  async exists(key: string): Promise<boolean> {
    const headers = this.sign({
      method: "HEAD",
      key,
      headers: {},
      payloadHash: EMPTY_SHA256,
      at: this.now(),
    });
    const res = await this.transport("HEAD", this.objectUrl(key), headers);
    return res.status === 200;
  }

  // -------------------------------------------------------------------------
  // Job-scoped helpers: the only sanctioned way to name a key
  // -------------------------------------------------------------------------

  /**
   * Presigned upload link for a browser-supplied file. The key is derived from
   * the verified `(user_id, job_id)` — the client never chooses it, so it can
   * never write into another user's prefix.
   */
  presignInputUpload(userId: UserId, jobId: JobId, name: string, expiresSeconds = 900): string {
    const key = `users/${userId}/jobs/${jobId}/input/${name}`;
    assertKeyOwnedBy(key, userId, jobId);
    return this.presign("PUT", key, expiresSeconds);
  }

  /** Presigned download for the worker: scoped to one input object. */
  presignInputDownload(userId: UserId, jobId: JobId, name: string, expiresSeconds = 3600): string {
    const key = `users/${userId}/jobs/${jobId}/input/${name}`;
    assertKeyOwnedBy(key, userId, jobId);
    return this.presign("GET", key, expiresSeconds);
  }

  /** Where the backend reads an output from when proxying a download. */
  presignOutputDownload(userId: UserId, jobId: JobId, name: string, expiresSeconds = 900): string {
    const key = `users/${userId}/jobs/${jobId}/out/${name}`;
    assertKeyOwnedBy(key, userId, jobId);
    return this.presign("GET", key, expiresSeconds);
  }
}

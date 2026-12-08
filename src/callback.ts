/**
 * Worker callback authentication.
 *
 * The GPU instance must be able to report progress and completion, but it must
 * NOT hold the Vast API key (it runs on a host we do not control) or any S3
 * credential. So the backend mints a token bound to a single `job_id` with an
 * expiry, and the worker presents that token on its callbacks.
 *
 * The destroy decision stays entirely on the backend: the worker can only
 * *report* a terminal state, never rent or release machines.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { JobId } from "./types.ts";

const DEFAULT_TTL_SECONDS = 12 * 60 * 60;

function secret(): string {
  return process.env.WORKER_CALLBACK_SECRET ?? "[WORKER_CALLBACK_SECRET]";
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function mac(payload: string): Buffer {
  return createHmac("sha256", secret()).update(payload).digest();
}

/**
 * Mint `<job_id>.<expires_at>.<mac>`.
 *
 * Only the job id and an expiry go in the clear; there is nothing user-chosen
 * in the payload, so the token cannot be used to assert anything else.
 */
export function signWorkerToken(jobId: JobId, ttlSeconds = DEFAULT_TTL_SECONDS, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = `${jobId}.${exp}`;
  return `${payload}.${b64url(mac(payload))}`;
}

export type TokenResult = { ok: true; jobId: JobId } | { ok: false; reason: string };

/**
 * Verify a callback token and that it authorises *this* job. A token minted for
 * job A is rejected for job B even though both are signed by the same key.
 */
export function verifyWorkerToken(token: string | null, expectedJobId: JobId, now = Date.now()): TokenResult {
  if (!token) return { ok: false, reason: "missing token" };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };

  const [jobId, expRaw, signature] = parts;
  if (!jobId || !expRaw || !signature) return { ok: false, reason: "malformed token" };

  if (!/^\d+$/.test(expRaw)) return { ok: false, reason: "malformed expiry" };
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < now) return { ok: false, reason: "token expired" };

  // Compare in constant time so a token cannot be discovered byte by byte.
  let provided: Buffer;
  try {
    provided = Buffer.from(signature, "base64url");
  } catch {
    return { ok: false, reason: "malformed signature" };
  }
  const expected = mac(`${jobId}.${expRaw}`);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: "bad signature" };
  }

  // Binding check: a valid signature for a different job is still not authority
  // over this one.
  if (jobId !== expectedJobId) return { ok: false, reason: "token is for another job" };

  return { ok: true, jobId };
}

/**
 * Stable per-job nonce used to make callback paths unguessable in addition to
 * the token check, so a scanner cannot even enumerate live jobs.
 */
export function jobNonce(jobId: JobId): string {
  return b64url(mac(`nonce.${jobId}`)).slice(0, 22);
}
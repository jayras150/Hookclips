/**
 * HTTP routing for the public API and the GPU-worker callbacks.
 *
 * Two trust domains meet here and are deliberately kept apart:
 *
 *   `/api/*`         — browser traffic. Identity comes from a Clerk JWT only.
 *   `/api/worker/*`  — traffic from a rented GPU instance that we do NOT trust
 *                      with a user session or cloud credentials. Identity comes
 *                      from an HMAC token bound to one `job_id`.
 *
 * A worker route can therefore never act on behalf of a user, and a user route
 * can never be reached by a worker token.
 */

import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";

import { requireUser, devUserFromHeader, AuthError, type AuthUser } from "../auth.ts";
import { verifyWorkerToken } from "../callback.ts";
import type { JobStore } from "../store.ts";
import { logKey, outputKey, TERMINAL_STATUSES } from "../types.ts";
import { StorageError, type StorageClient } from "../storage.ts";
import {
  LIMITS,
  parseJobRequest,
  ValidationError,
  type EditStep,
  type JobSource,
  type JobSpec,
} from "../steps.ts";

export interface ApiDeps {
  store: JobStore;
  storage: StorageClient;
  /** Rejects a request nobody is driving. */
  now?: () => number;
}

type Headers = Record<string, string | string[] | undefined>;

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  deps: ApiDeps;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/**
 * The address a rented GPU instance can reach this backend on. It must be
 * configured (tunnel or public host); a request-derived host is the backend's
 * listening address (127.0.0.1:8787), which the instance cannot dial.
 */
function publicBaseUrl(): string | null {
  const raw = process.env.PUBLIC_BASE_URL?.trim();
  if (!raw || raw === "[PUBLIC_BASE_URL]") return null;
  return raw.replace(/\/+$/, "");
}

const MAX_BODY_BYTES = 1024 * 1024; // a job spec is a few kB; 1 MB is generous

/** Canonical lowercase UUIDv4 shape, the only id form the server ever mints. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    // The API is a JSON surface; nothing here should be framed or sniffed.
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(payload);
}

function sendEmpty(res: ServerResponse, status: number): void {
  res.writeHead(status, { "cache-control": "no-store" });
  res.end();
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > MAX_BODY_BYTES) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "request body is not valid JSON");
  }
}

function noStore(res: ServerResponse): void {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
}

/**
 * Identify the caller. Clerk is the only real path; the dev header is gated on
 * an explicit opt-in env var and a non-production NODE_ENV so it cannot be
 * reachable in a deployment.
 */
async function caller(headers: Headers): Promise<AuthUser> {
  const dev = devUserFromHeader(headers);
  if (dev) return dev;
  return requireUser(headers);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Route table: `[method, pattern, handler]`. `:name` captures one segment. */
type Handler = (ctx: Ctx, params: Record<string, string>) => Promise<void>;
interface Route {
  method: string;
  segments: string[];
  handler: Handler;
}

export function createRouter(deps: ApiDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const routes: Route[] = [];

  const route = (method: string, pattern: string, handler: Handler): void => {
    routes.push({ method, segments: pattern.split("/").filter(Boolean), handler });
  };

  // -- browser: uploads ----------------------------------------------------
  route("POST", "/api/uploads/presign", presignUpload);

  // -- browser: jobs -------------------------------------------------------
  route("POST", "/api/jobs", createJob);
  route("GET", "/api/jobs", listJobs);
  route("GET", "/api/jobs/:jobId", getJob);
  route("POST", "/api/jobs/:jobId/cancel", cancelJob);
  route("POST", "/api/jobs/:jobId/retry", retryJob);
  route("DELETE", "/api/jobs/:jobId", deleteJob);
  route("GET", "/api/jobs/:jobId/events", jobEvents);
  route("GET", "/api/jobs/:jobId/download/:name", downloadJob);

  // -- worker callbacks (HMAC token, never a user session) -----------------
  route("GET", "/api/worker/:jobId/manifest", workerManifest);
  route("GET", "/api/worker/:jobId/bootstrap", workerBootstrap);
    route("GET", "/api/worker/:jobId/runner", workerRunner);
    route("GET", "/api/worker/:jobId/transcriber", workerTranscriber);
  route("POST", "/api/worker/:jobId/progress", workerProgress);
  route("POST", "/api/worker/:jobId/finish", workerFinish);
  route("POST", "/api/worker/:jobId/artifact", workerArtifact);

  route("GET", "/api/config", publicConfig);

    // -- browser: the single-page UI ----------------------------------------
    route("GET", "/", serveIndex);
    route("GET", "/web/:file", serveAsset);

  return (req, res) => {
    void dispatch(req, res, routes, deps);
  };
}

  /**
   * Static assets for the UI. Only a flat allow-list is served, so there is no
   * directory traversal to defend against and no MIME guessing: the browser gets
   * `text/html`, `text/javascript` or `text/css` and nothing else.
   */
  const WEB_DIR = new URL("../../web/", import.meta.url);

  const ASSETS: Record<string, { file: string; type: string }> = {
    "index.html": { file: "index.html", type: "text/html; charset=utf-8" },
    "app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
    "app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  };

  /**
   * Hosts Clerk's browser SDK calls. The publishable key embeds the Frontend
   * API host, which is the source of truth: the page must reach it or
   * `clerk.load()` never completes, so sign-in renders as an empty form with no
   * provider buttons. A custom domain (clerk.hookclip.pro) is not covered by the
   * wildcard `*.clerk.accounts.dev`, which is why it is allowed explicitly.
   */
  function clerkFapiOrigins(): string[] {
    const origins = new Set<string>();
    const add = (raw: string | undefined): void => {
      const value = (raw ?? "").trim();
      if (!value || /^\[.*\]$/.test(value)) return;
      try {
        const url = new URL(value);
        if (url.protocol === "https:") origins.add(url.origin);
      } catch {
        /* malformed setting: nothing safe to allow */
      }
    };
    add(process.env.CLERK_CDN_URL);
    add(process.env.CLERK_ISSUER);
    const publishable = (process.env.CLERK_PUBLISHABLE_KEY ?? "").trim();
    if (publishable.startsWith("pk_")) {
      const encoded = publishable.split("_").slice(2).join("_");
      try {
        const host = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "");
        if (host.includes(".")) origins.add(`https://${host}`);
      } catch {
        /* malformed key: the remaining config covers the common case */
      }
    }
    return [...origins];
  }

  function contentSecurityPolicy(): string {
    const clerkApi = "https://*.clerk.accounts.dev https://*.clerk.com";
    const fapi = clerkFapiOrigins();
    // Clerk creates its own workers from blob: URLs; without worker-src they are
    // blocked and the SDK silently falls back to a broken state.
    const workerSrc = ["'self'", "blob:", ...fapi];
    const scriptSrc = ["'self'", "https://*.clerk.accounts.dev", "https://*.clerk.com", ...fapi];
    return (
      `default-src 'self'; script-src ${scriptSrc.join(" ")}; ` +
      `connect-src 'self' ${clerkApi} ${fapi.join(" ")}; ` +
      `worker-src ${workerSrc.join(" ")}; ` +
      "img-src 'self' data: https://img.clerk.com; style-src 'self' 'unsafe-inline'; " +
      "frame-ancestors 'none'; base-uri 'none'"
    );
  }

  async function serveIndex(ctx: Ctx): Promise<void> {
    await sendIndex(ctx.res);
  }

  /**
   * `index.html` is a template: the Clerk publishable key and CDN origin are
   * configuration, so they are substituted when the page is served rather than
   * baked into the file. Baking them would mean hand-editing HTML to deploy, and
   * the file would drift from whatever the process is actually configured with.
   */
  async function sendIndex(res: ServerResponse): Promise<void> {
    const raw = await readFile(new URL("index.html", WEB_DIR), "utf8");
    const publishable = (process.env.CLERK_PUBLISHABLE_KEY ?? "").trim() || "[CLERK_PUBLISHABLE_KEY]";
    const cdn = ((process.env.CLERK_CDN_URL ?? "").trim() || "[CLERK_CDN_URL]").replace(/\/+$/, "");
    // Cache-bust: Cloudflare rewrites our no-cache into a 4h max-age keyed on the
    // URL, so a redeploy served under the same URL stays stale until the TTL ends.
    const [js, css] = await Promise.all([
      stat(new URL("app.js", WEB_DIR)).then((s) => s.mtimeMs),
      stat(new URL("app.css", WEB_DIR)).then((s) => s.mtimeMs),
    ]);
    const html = raw
      .split("[CLERK_PUBLISHABLE_KEY]").join(escapeHtmlAttr(publishable))
      .split("[CLERK_CDN_URL]").join(escapeHtmlAttr(cdn))
      .split('href="/web/app.css"').join(`href="/web/app.css?v=${css}"`)
      .split('src="/web/app.js"').join(`src="/web/app.js?v=${js}"`);
    writeHtml(res, html);
  }

  async function serveAsset(ctx: Ctx, params: Record<string, string>): Promise<void> {
    const name = params.file!;
    if (name === "index.html") {
      await sendIndex(ctx.res);
      return;
    }
    const asset = Object.hasOwn(ASSETS, name) ? ASSETS[name] : undefined;
    if (!asset) {
      sendJson(ctx.res, 404, { error: "not_found" });
      return;
    }
    const body = await readFile(new URL(asset.file, WEB_DIR));
    ctx.res.statusCode = 200;
    ctx.res.setHeader("content-type", asset.type);
    ctx.res.setHeader("content-security-policy", contentSecurityPolicy());
    ctx.res.setHeader("x-frame-options", "DENY");
    ctx.res.setHeader("cache-control", "no-cache");
    ctx.res.end(body);
  }

  function writeHtml(res: ServerResponse, html: string): void {
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("content-security-policy", contentSecurityPolicy());
    res.setHeader("x-frame-options", "DENY");
    res.setHeader("cache-control", "no-cache");
    res.end(html);
  }

  /** Minimal attribute escaping: the substituted values are config, not input. */
  function escapeHtmlAttr(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  routes: Route[],
  deps: ApiDeps,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const parts = url.pathname.split("/").filter(Boolean);
  const method = (req.method ?? "GET").toUpperCase();

  noStore(res);

  for (const candidate of routes) {
    if (candidate.method !== method) continue;
    if (candidate.segments.length !== parts.length) continue;

    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < parts.length; i++) {
      const seg = candidate.segments[i]!;
      if (seg.startsWith(":")) {
        params[seg.slice(1)] = decodeURIComponent(parts[i]!);
      } else if (seg !== parts[i]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    try {
      await candidate.handler({ req, res, url, deps }, params);
    } catch (err) {
      reportError(res, err);
    }
    return;
  }

  sendJson(res, 404, { error: "not_found" });
}

function reportError(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof ValidationError) {
    sendJson(res, 400, { error: "invalid_request", field: err.field, message: err.message });
    return;
  }
  if (err instanceof AuthError) {
    sendJson(res, err.status, { error: "unauthorized", message: err.message });
    return;
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { error: "request_failed", message: err.message });
    return;
  }
  // A misconfigured storage client is an operator error, not a bug in a
  // request. Its message names the offending setting and is safe to show.
  if (err instanceof StorageError) {
    console.error("storage error:", err.message);
    sendJson(res, err.status, { error: "storage_misconfigured", message: err.message });
    return;
  }
  // Never leak internals: log server-side, answer generically.
  console.error("unhandled API error:", err);
  sendJson(res, 500, { error: "internal_error" });
}

// ---------------------------------------------------------------------------
// Browser handlers
// ---------------------------------------------------------------------------

async function publicConfig(ctx: Ctx): Promise<void> {
  sendJson(ctx.res, 200, {
    clerk_publishable_key: process.env.CLERK_PUBLISHABLE_KEY ?? "[CLERK_PUBLISHABLE_KEY]",
    clerk_cdn_url: process.env.CLERK_CDN_URL ?? "[CLERK_CDN_URL]",
    limits: LIMITS,
  });
}

/**
 * A job is created in `queued` and owned by the verified caller. The `job_id`
 * is a server-generated UUID: never accepted from the client, so a user cannot
 * choose an id that collides with someone else's.
 */
async function createJob(ctx: Ctx): Promise<void> {
  const user = await caller(ctx.req.headers);

  const body = await readJsonBody(ctx.req);
  // A client may name the job it already presigned an upload for. That id is
  // accepted only when this user owns a reservation for it, otherwise the
  // server picks the id itself. Either way the id is never trusted for
  // isolation: `user_id` comes from the verified token regardless.
  const jobId = await resolveJobId(ctx, user.user_id, body);
  // `parseJobRequest` is a pure, synchronous function of the request body, so
  // the reserved keys are fetched first and handed to it as a set predicate.
  const reserved = await ctx.deps.store.reservedUploadKeys(user.user_id, jobId);
  const spec: JobSpec = parseJobRequest(body, user.user_id, jobId, (key) => reserved.has(key));

  const row = await ctx.deps.store.create({ job_id: jobId, user_id: user.user_id, spec });
  await ctx.deps.store.appendEvent(jobId, "info", "job accepted and queued");

  sendJson(ctx.res, 201, { job: await ctx.deps.store.toView(row) });
}

/**
 * Decide the job id for a new job. A reservation proves the caller presigned an
 * upload under that id, so reusing it is safe and is what lets the upload flow
 * work at all. Anything else gets a fresh server-side id.
 */
async function resolveJobId(ctx: Ctx, userId: string, body: unknown): Promise<string> {
  const requested =
    typeof body === "object" && body !== null ? (body as Record<string, unknown>).job_id : undefined;
  if (typeof requested === "string" && UUID_RE.test(requested)) {
    // Reusing the id is safe only if this user actually holds upload
    // reservations under it; otherwise it is an attacker-chosen id.
    if (await ctx.deps.store.hasAnyReservation(userId, requested)) return requested;
  }
  return randomUUID();
}

async function listJobs(ctx: Ctx): Promise<void> {
  const user = await caller(ctx.req.headers);
  const limitRaw = Number(ctx.url.searchParams.get("limit") ?? "50");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 50;

  const rows = await ctx.deps.store.listForUser(user.user_id, limit);
  sendJson(ctx.res, 200, { jobs: await Promise.all(rows.map((r) => ctx.deps.store.toView(r))) });
}

async function getJob(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  // 404, not 403: a probe must not learn whether another user's job exists.
  if (!row) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }
  sendJson(ctx.res, 200, { job: await ctx.deps.store.toView(row) });
}

async function cancelJob(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  if (!row) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }
  // Cancelling is a status write; the runner's `finally` destroys the instance
  // on its next tick, so the GPU stops even if the worker is mid-render.
  await ctx.deps.store.setStatus(row.job_id, "canceled", { error: "canceled by user" });
  await ctx.deps.store.appendEvent(row.job_id, "warn", "canceled by user");
  const after = await ctx.deps.store.getForUser(user.user_id, row.job_id);
  sendJson(ctx.res, 200, { job: after ? await ctx.deps.store.toView(after) : null });
}

/**
 * Remove a finished job from the owner's list. A live job may still have a
 * Vast instance attached, and deleting its `instances` row (via cascade) would
 * make the reaper lose track of a billing GPU, so only terminal rows go.
 */
async function deleteJob(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  if (!row) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }
  if (!TERMINAL_STATUSES.has(row.status)) {
    sendJson(ctx.res, 409, { error: "job_is_active" });
    return;
  }
  // S3 objects of a succeeded job are intentionally left in place: orphaned
  // objects are acceptable for now (the storage client has no delete method).
  const deleted = await ctx.deps.store.deleteForUser(user.user_id, row.job_id);
  sendJson(ctx.res, deleted ? 200 : 404, deleted ? { ok: true } : { error: "not_found" });
}

/**
 * Retry a finished job. Re-queues a *new* job that reuses the failed job's
 * validated spec, so the client never re-sends editing options or re-uploads a
 * source that is already in storage. The original job is left intact: it stays
 * in the list as history, and its recount is what the UI shows on the new card.
 */
async function retryJob(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  if (!row) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }
  // Only a run that ended badly is retryable. Retrying a live job would race
  // the runner; retrying a succeeded one would duplicate work silently.
  const retryable: ReadonlySet<string> = new Set(["failed", "canceled"]);
  if (!retryable.has(row.status)) {
    throw new HttpError(409, "job is not retryable");
  }

  // The stored spec is trusted: it was validated by `parseJobRequest` before
  // insert and round-trips byte for byte (see the `spec_json` comment).
  const spec = JSON.parse(row.spec_json) as JobSpec;
  const newId = randomUUID();
  const created = await ctx.deps.store.create({ job_id: newId, user_id: user.user_id, spec });
  await ctx.deps.store.appendEvent(newId, "info", `retry of ${row.job_id}`);
  sendJson(ctx.res, 201, { job: await ctx.deps.store.toView(created) });
}

async function jobEvents(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  if (!row) {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }
  const after = Number(ctx.url.searchParams.get("after") ?? "0");
  const events = await ctx.deps.store.events(
    row.job_id,
    Number.isFinite(after) ? Math.max(0, Math.trunc(after)) : 0,
    200,
  );
  sendJson(ctx.res, 200, { events });
}

/**
 * Output download. The stored key is derived from the *verified* user and the
 * path `jobId`, so a client-supplied name is only ever a basename: `../` cannot
 * climb out, and another user's job resolves to 404 before any storage call.
 */
async function downloadJob(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const user = await caller(ctx.req.headers);
  const row = await ctx.deps.store.getForUser(user.user_id, params.jobId!);
  if (!row || row.status !== "succeeded") {
    sendJson(ctx.res, 404, { error: "not_found" });
    return;
  }

  const name = safeBasename(params.name!);
  const key = name.endsWith(".log")
    ? logKey(user.user_id, row.job_id, name)
    : outputKey(user.user_id, row.job_id, name);

  ctx.deps.storage.assertConfigured();
  const signed = ctx.deps.storage.presign("GET", key, 900);
  // Redirect rather than proxy: the browser talks to storage directly, so the
  // backend never streams a multi-hundred-MB file through its own memory.
  ctx.res.writeHead(302, { location: signed, "cache-control": "no-store" });
  ctx.res.end();
}

function safeBasename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  if (clean === "" || clean.length > 128) throw new HttpError(400, "invalid file name");
  return clean;
}

/**
 * Presign a direct browser→storage upload. The backend chooses the key from the
 * verified user id and a freshly generated job id, so the browser uploads
 * straight to storage without ever being able to name a key itself.
 */
async function presignUpload(ctx: Ctx): Promise<void> {
  const user = await caller(ctx.req.headers);
  // Name the missing setting instead of letting `new URL("[S3_ENDPOINT]")`
  // become an opaque 500 deep inside the signer.
  ctx.deps.storage.assertConfigured();
  const body = (await readJsonBody(ctx.req)) as {
    filename?: unknown;
    content_type?: unknown;
    bytes?: unknown;
    sidecars?: unknown;
  };

  const jobId = randomUUID();
  const base = `users/${user.user_id}/jobs/${jobId}/input/`;

  /** One file: validate, presign, and describe. */
  const prepare = (raw: unknown, label: string) => {
    const entry = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const filename = safeBasename(typeof entry.filename === "string" ? entry.filename : "");
    const bytes = typeof entry.bytes === "number" ? entry.bytes : Number(entry.bytes ?? 0);
    if (!Number.isFinite(bytes) || bytes <= 0) {
      throw new HttpError(400, `${label}.bytes must be a positive number`);
    }
    if (bytes > LIMITS.maxUploadBytes) {
      throw new HttpError(413, `${label} exceeds the upload limit`);
    }
    const contentType =
      typeof entry.content_type === "string" && entry.content_type !== ""
        ? entry.content_type
        : "application/octet-stream";
    return {
      name: filename,
      key: `${base}${filename}`,
      url: ctx.deps.storage.presignInputUpload(user.user_id, jobId, filename, 900),
      content_type: contentType,
    };
  };

  const primary = prepare(body, "body");
  const sidecars = Array.isArray(body.sidecars) ? body.sidecars.map((s, i) => prepare(s, `sidecars[${i}]`)) : [];

  // Two files with the same name would collide in the same prefix; the second
  // would silently overwrite the first.
  const names = [primary, ...sidecars].map((f) => f.name);
  if (new Set(names).size !== names.length) {
    throw new HttpError(400, "duplicate filenames in one upload request");
  }

    // Record the reservation so a later `POST /api/jobs` may reuse this job id and
      // reference exactly these keys. Without this row the client would have to be
      // trusted to hand back the right id, which is precisely what we refuse to do.
      const all = [primary, ...sidecars];
      for (const file of all) {
        await ctx.deps.store.reserveUpload(user.user_id, jobId, file.name, file.key);
      }

  sendJson(ctx.res, 200, {
    job_id: jobId,
      uploads: all,
    // Back-compat for a single-file client: the first upload's fields.
    upload_url: primary.url,
    key: primary.key,
    filename: primary.name,
  });
}

// ---------------------------------------------------------------------------
// Worker handlers
// ---------------------------------------------------------------------------

/**
 * A worker callback is authorised by the HMAC token in the query string, and
 * that token names exactly one job. There is no path where a token for job A
 * mutates job B.
 */
function authorizeWorker(ctx: Ctx, jobId: string): void {
  const token = ctx.url.searchParams.get("token");
  const result = verifyWorkerToken(token, jobId);
  if (!result.ok) throw new HttpError(401, "worker token rejected");
}

async function workerManifest(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const manifest = await ctx.deps.store.getManifest(jobId);
  if (!manifest) throw new HttpError(404, "manifest not ready");
  sendJson(ctx.res, 200, JSON.parse(manifest) as unknown);
}

/**
 * The absolute URL a rented GPU instance must dial to reach this backend.
 *
 * `ctx.url` is parsed against a placeholder origin (`http://localhost`) because
 * the backend sits behind a tunnel or proxy and does not know its own public
 * name. Rebuilding from `req.url` therefore emits `http://localhost/...`, which
 * the instance resolves to itself — the worker fetched its own port 80 and died
 * with `curl: (7) Connection refused`. The public base is the only correct
 * source, so a missing one is a server misconfiguration, not a client error.
 */
function publicUrl(ctx: Ctx, pathname: string): string {
  const base = publicBaseUrl();
  if (!base) throw new HttpError(500, "PUBLIC_BASE_URL is not configured");
  const token = ctx.url.searchParams.get("token") ?? "";
  return `${base}${pathname}?token=${encodeURIComponent(token)}`;
}

/**
 * The bootstrap script is fetched by `onstart`. It is the same body the image
 * would otherwise have baked in, but delivered over HTTPS so a manifest change
 * does not require a new image.
 */
async function workerBootstrap(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = BOOTSTRAP_SH(jobId, publicUrl(ctx, `/api/worker/${encodeURIComponent(jobId)}/bootstrap`));
  ctx.res.writeHead(200, {
    "content-type": "text/x-shellscript; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  ctx.res.end(body);
}

/**
 * The runner as a file: `run_job.py` fetched over HTTPS so the GPU image needs
 * only curl and python3. It is job-scoped like every other worker route.
 */
async function workerRunner(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = await readFile(new URL("../../src/worker/run_job.py", import.meta.url));
  ctx.res.writeHead(200, {
    "content-type": "text/x-python; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  ctx.res.end(body);
}

/**
 * The transcribe script as a file, job-scoped like `workerRunner`. The bootstrap
 * downloads it right after the runner so the worker can run Whisper on the GPU
 * without a private image.
 */
async function workerTranscriber(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = await readFile(new URL("../../src/worker/transcribe.py", import.meta.url));
  ctx.res.writeHead(200, {
    "content-type": "text/x-python; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
  });
  ctx.res.end(body);
}

/**
 * The provisioning for a *plain* base image. Every step is skipped when the tool is
 * already present, so the same bootstrap runs unchanged on a pre-baked worker
 * image (paying roughly nothing) and on a public CUDA image (installing what it
 * lacks). This is what removes the need for a private registry.
 */
function PROVISION_SH(): string {
  return [
    "# -- provisioning (idempotent: only fills in what the image lacks) --------",
    "as_root() { if [ \"$(id -u)\" = 0 ]; then \"$@\"; elif command -v sudo >/dev/null 2>&1; then sudo \"$@\"; else \"$@\"; fi; }",
        "apk() { command -v apt-get >/dev/null 2>&1 || return 0; as_root apt-get update -qq >/dev/null 2>&1 || true; }",
    "need=''",
        "for c in python3 curl git; do command -v \"$c\" >/dev/null 2>&1 || need=\"$need $c\"; done",
        "command -v xz >/dev/null 2>&1 || need=\"$need xz-utils\"",
    "if [ -n \"$need\" ]; then",
    "  echo \"[prov] apt install:$need\"",
        "  apk",
        "  # Install one package at a time so a single unavailable name cannot abort the",
        "  # rest; the post-condition below is what actually decides success.",
        "  for p in $need; do as_root apt-get install -y --no-install-recommends \"$p\" >/dev/null 2>&1 || true; done",
    "fi",
        "missing=''",
        "for c in python3 curl; do command -v \"$c\" >/dev/null 2>&1 || missing=\"$missing $c\"; done",
        "if [ -n \"$missing\" ]; then echo \"[prov] missing:$missing\"; exit 1; fi",
        // `tar -xJf` needs xz but its failure message is buried in tar's error;
        // name the real cause instead of dying inside the extract.
        "command -v xz >/dev/null 2>&1 || { echo '[prov] missing: xz (xz-utils)'; exit 1; }",
    "",
    // `command -v ffmpeg` is not enough. A distro build can be new enough for
    // ffmpeg-skill yet lack h264_nvenc (Ubuntu 24.04 ships 6.1 without it), so
    // every --hw step silently re-encodes on the CPU. Gate on the encoder.
    // `grep -q` exits at the first match and SIGPIPEs ffmpeg (141); under the
    // bootstrap's `set -o pipefail` that made this report "no NVENC" on a build
    // that has it, so every job died in provisioning. Count instead: the whole
    // list is read and ffmpeg exits 0.
    "has_nvenc() { ffmpeg -hide_banner -encoders 2>/dev/null | grep -c h264_nvenc | grep -qv '^0$'; }",
    "ffmpeg_major() { ffmpeg -hide_banner -version 2>/dev/null | head -1 | sed -n 's/.*version[^0-9]*\\([0-9][0-9]*\\)\\..*/\\1/p'; }",
    "if ! has_nvenc || [ \"$(ffmpeg_major)\" -lt 6 ] 2>/dev/null; then",
    "  arch=\"$(uname -m)\"; case \"$arch\" in x86_64) fa=linux64 ;; aarch64|arm64) fa=linuxarm64 ;; *) echo \"[prov] unsupported arch $arch\"; exit 1 ;; esac",
    "  ver=\"${HOOKCLIP_FFMPEG_VERSION:-9.1}\"",
    "  echo \"[prov] ffmpeg $ver\"",
    "  curl -fsSL --retry 5 --retry-delay 3 -o /tmp/ffmpeg.tar.xz \\",
    "    \"https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n${ver}-latest-${fa}-gpl-${ver}.tar.xz\" || exit 1",
        "  as_root mkdir -p /opt/ffmpeg",
        "  as_root tar -xJf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=1 && rm -f /tmp/ffmpeg.tar.xz",
        "  for b in ffmpeg ffprobe; do as_root ln -sf \"/opt/ffmpeg/bin/$b\" \"/usr/local/bin/$b\"; done",
                // A symlink alone does not win if the old build sits earlier on PATH or
                // if the skill resolves the first `ffmpeg` it finds; make the new one
                // authoritative for this script and every child process.
                "  export PATH=\"/opt/ffmpeg/bin:$PATH\"",
    "  hash -r",
    "  has_nvenc || {",
    "    echo \"[prov] ffmpeg $(ffmpeg_major) has no h264_nvenc; refusing to encode on the CPU\"",
    "    echo \"[prov] which=$(command -v ffmpeg) ldd:\"",
    "    ldd /opt/ffmpeg/bin/ffmpeg 2>&1 | grep -iE 'nvidia|not found' | head -8",
    "    /opt/ffmpeg/bin/ffmpeg -hide_banner -encoders 2>&1 | grep -iE 'nvenc|nvidia' | head -5",
    "    exit 1",
    "  }",
    "fi",
    "if ! command -v yt-dlp >/dev/null; then",
    "  echo '[prov] yt-dlp'",
        "  ytv=\"${HOOKCLIP_YTDLP_VERSION:-latest}\"",
        "  curl -fsSL --retry 5 --retry-delay 3 -o /tmp/yt-dlp \\",
        "    \"https://github.com/yt-dlp/yt-dlp/releases/download/${ytv}/yt-dlp_linux\" \\",
        "    || curl -fsSL --retry 5 --retry-delay 3 -o /tmp/yt-dlp \\",
        "         \"https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux\" || exit 1",
        "  chmod +x /tmp/yt-dlp",
        "  as_root mv /tmp/yt-dlp /usr/local/bin/yt-dlp || exit 1",
    "fi",
    "SKILL=\"${FFMPEG_SKILL_DIR:-/opt/ffmpeg-skill}\"",
    "if [ ! -d \"$SKILL/scripts\" ]; then",
    "  echo '[prov] ffmpeg-skill'",
    "  as_root mkdir -p \"$SKILL\"",
    "  as_root git clone --depth 1 --branch \"${HOOKCLIP_SKILL_REF:-main}\" https://github.com/kajisho5/ffmpeg-skill.git \"$SKILL\" || exit 1",
    "fi",
    // GPU speech-to-text for subtitle steps. Idempotent: install only when the
    // import fails. openai-whisper pulls torch, which the vastai/pytorch base
    // image already provides, so this is a no-op there; on a plain CUDA image
    // pip adds torch. The model is the official large-v3-turbo alias.
    "if ! python3 -c 'import whisper' >/dev/null 2>&1; then",
    "  echo '[prov] openai-whisper'",
    "  as_root apt-get install -y --no-install-recommends python3-pip >/dev/null 2>&1 || true",
    "  if ! as_root pip3 install --no-cache-dir openai-whisper >/dev/null 2>&1; then",
    "    as_root pip3 install --no-cache-dir --break-system-packages openai-whisper >/dev/null 2>&1 || true",
    "  fi",
    "  python3 -c 'import whisper' >/dev/null 2>&1 || echo '[prov] openai-whisper import still failing'",
    "fi",
    // Pre-fetch the weights once so the first job does not pay the download.
    // download_root matches transcribe.py's CACHE_DIR. Failure is non-fatal.
    "if python3 -c 'import whisper' >/dev/null 2>&1 && [ \"${HOOKCLIP_SKIP_MODEL_PREFETCH:-0}\" != 1 ]; then",
    "  as_root mkdir -p /opt/hookclip/whisper && as_root chmod -R a+rwX /opt/hookclip/whisper",
    "  python3 - <<'PY' >/dev/null 2>&1 || echo '[prov] model prefetch skipped (first job will download)'",
    "import whisper",
    "whisper.load_model('large-v3-turbo', device='cpu', download_root='/opt/hookclip/whisper')",
    "PY",
    "fi",
    "echo \"[prov] ffmpeg=$(ffmpeg -hide_banner -version 2>/dev/null | head -1)\"",
        "if [ -z \"$(ffmpeg_major)\" ] || [ \"$(ffmpeg_major)\" -lt 6 ]; then echo '[prov] ffmpeg is older than 6.1; ffmpeg-skill would refuse every step'; exit 1; fi",
    "",
  ].join("\n");
}

/** Mirrors `buildOnstart` in `src/vast.ts`: the instance-side entrypoint. */
function BOOTSTRAP_SH(jobId: string, manifestUrl: string): string {
  // Swap only the path segment. The greedy `/bootstrap.*$` used to swallow the
  // `?token=...` query as well, so the worker fetched the manifest and runner
  // unauthenticated and died on `curl: (22) ... 401`.
  const manifest = manifestUrl.replace(/\/bootstrap(?=[?#]|$)/, "/manifest");
  const runner = manifestUrl.replace(/\/bootstrap(?=[?#]|$)/, "/runner");
  const transcriber = manifestUrl.replace(/\/bootstrap(?=[?#]|$)/, "/transcriber");
  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `echo "[hookclip] job ${jobId} starting"`,
    // The workdir and the runner are fetched, never assumed: the same script
    // then runs unchanged on any base image that has curl and python3.
    "mkdir -p /work/job/staged /opt/hookclip 2>/dev/null || true",
    ...PROVISION_SH().split("\n"),
    'curl --fail --silent --show-error --retry 5 --retry-delay 3 \\',
    `  -o /work/job/manifest.json '${manifest}'`,
    'curl --fail --silent --show-error --retry 5 --retry-delay 3 \\',
    `  -o /opt/hookclip/run_job.py '${runner}'`,
    'curl --fail --silent --show-error --retry 5 --retry-delay 3 \\',
    `  -o /opt/hookclip/transcribe.py '${transcriber}'`,
    "cd /work/job",
    "python3 /opt/hookclip/run_job.py /work/job/manifest.json",
    'echo "[hookclip] worker finished; instance will be destroyed by the backend"',
    "",
  ].join("\n");
}

/**
 * Progress beacon. It writes *only* the progress row: a compromised worker must
 * not be able to move a job to `succeeded`, which would publish an output that
 * may not exist.
 */
async function workerProgress(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = (await readJsonBody(ctx.req)) as {
    step_index?: unknown;
    step_total?: unknown;
    label?: unknown;
    level?: unknown;
  };
  const index = Number(body.step_index ?? 0);
  const total = Number(body.step_total ?? 0);
  const label = typeof body.label === "string" ? body.label.slice(0, 200) : "working";

  if (!Number.isInteger(index) || index < 0) throw new HttpError(400, "invalid step_index");
  if (!Number.isInteger(total) || total < 0) throw new HttpError(400, "invalid step_total");

  await ctx.deps.store.setProgress(jobId, index, total, label);
  // Worker flags a CPU fallback (e.g. NVENC unavailable) via level: "warn".
  if (body.level === "warn") {
    await ctx.deps.store.appendEvent(jobId, "warn", label);
  }
  sendEmpty(ctx.res, 204);
}

/**
 * Terminal report. The worker may only assert `succeeded` or `failed`; it can
 * never rent, stop or destroy an instance — that stays on the backend.
 */
async function workerFinish(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = (await readJsonBody(ctx.req)) as { status?: unknown; error?: unknown };
  const status = body.status === "succeeded" ? "succeeded" : "failed";
  const error = typeof body.error === "string" ? body.error.slice(0, 1000) : null;

  await ctx.deps.store.setStatus(jobId, status, { error });
    await ctx.deps.store.appendEvent(
    jobId,
    status === "succeeded" ? "info" : "error",
    status === "succeeded" ? "worker reported success" : `worker reported failure: ${error ?? "unknown"}`,
  );
  sendEmpty(ctx.res, 204);
}

async function workerArtifact(ctx: Ctx, params: Record<string, string>): Promise<void> {
  const jobId = params.jobId!;
  authorizeWorker(ctx, jobId);

  const body = (await readJsonBody(ctx.req)) as { name?: unknown; bytes?: unknown };
  const bytes = Number(body.bytes ?? 0);
  if (!Number.isFinite(bytes) || bytes < 0) throw new HttpError(400, "invalid byte count");

  await ctx.deps.store.setArtifactBytes(jobId, bytes);
  sendEmpty(ctx.res, 204);
}

/** Unused import guard: keeps `createReadStream` honest if streaming is added. */
void createReadStream;
export type { EditStep, JobSource };
export { PROVISION_SH, BOOTSTRAP_SH };

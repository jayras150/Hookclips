import type { PresignResponse } from "./types";

/** API client mirroring web/app.js: bearer token, one retry on 401. */

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export type GetToken = () => Promise<string | null>;

export interface ApiFetchOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface UploadStatusSink {
  (msg: string, state: "pending" | "ok" | "error"): void;
}

async function describe(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string"
      ? body.error
      : `request failed (${res.status})`;
  } catch {
    return `request failed (${res.status})`;
  }
}

export async function apiFetch(
  path: string,
  getToken: GetToken,
  options: ApiFetchOptions = {},
): Promise<Response> {
  async function send(): Promise<Response> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    const token = await getToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const payload = options.body;
    let body: BodyInit | null | undefined =
      typeof payload === "string" || payload instanceof Blob
        ? (payload as BodyInit)
        : undefined;
    if (
      payload !== undefined &&
      payload !== null &&
      typeof payload !== "string" &&
      !(payload instanceof Blob)
    ) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(payload);
    }
    return fetch(path, { method: options.method, headers, body });
  }

  const res = await send();
  if (res.status === 401) {
    // One retry after a refresh: the token may simply have expired.
    const retried = await send();
    if (!retried.ok) throw new ApiError(await describe(retried), retried.status);
    return retried;
  }
  if (!res.ok) throw new ApiError(await describe(res), res.status);
  return res;
}

/**
 * Upload the picked files directly to S3 with presigned PUTs.
 * The server mints the `job_id` and reserves the object keys against it, so the
 * job created next can reuse that id and reference exactly these keys. The
 * client never invents an id. Port of web/app.js uploadFiles.
 */
export async function uploadFiles(
  fileList: FileList | File[],
  getToken: GetToken,
  setStatus: UploadStatusSink,
): Promise<{ jobId: string; sourceKey: string; srtKey: string | null }> {
  const files = Array.from(fileList);
  if (files.length === 0) throw new Error("Select a video file.");

  const video = files.find(
    (f) =>
      f.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi)$/i.test(f.name),
  );
  const srt = files.find((f) => /\.srt$/i.test(f.name));
  if (!video) throw new Error("Select a video file.");

  const presignBody: Record<string, unknown> = {
    filename: video.name,
    bytes: video.size,
    content_type: video.type || "video/mp4",
  };
  if (srt) {
    presignBody.sidecars = [
      { filename: srt.name, bytes: srt.size, content_type: "text/plain" },
    ];
  }

  setStatus("Preparing upload...", "pending");
  const res = await apiFetch("/api/uploads/presign", getToken, {
    method: "POST",
    body: presignBody,
  });
  const { job_id: jobId, uploads } = (await res.json()) as PresignResponse;

  for (const item of uploads) {
    const file = item.name === video.name ? video : srt;
    if (!file) continue;
    setStatus(`Uploading ${item.name}...`, "pending");
    const put = await fetch(item.url, {
      method: "PUT",
      body: file,
      headers: { "content-type": item.content_type },
    });
    if (!put.ok) throw new Error(`upload failed for ${item.name} (${put.status})`);
  }

  const videoItem = uploads.find((u) => u.name === video.name);
  const srtItem = srt ? uploads.find((u) => u.name === srt.name) : undefined;
  if (!videoItem) throw new Error("video upload failed");

  setStatus("Upload complete.", "ok");
  return {
    jobId,
    sourceKey: videoItem.key,
    srtKey: srtItem?.key ?? null,
  };
}

// ---------------------------------------------------------------------------
// Status labels — copied verbatim from web/app.js.
// ---------------------------------------------------------------------------

export const STATUS_LABEL: Record<string, string> = {
  queued: "Queued",
  provisioning: "Preparing GPU",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  canceled: "Canceled",
};

export const STATUS_SUMMARY: Record<string, string> = {
  queued: "Waiting for a worker",
  provisioning: "Spinning up the machine",
  running: "Processing your clips",
  succeeded: "Ready to download",
  failed: "Stopped due to an error",
  canceled: "Canceled by you",
};

export const ACTIVE = new Set(["queued", "provisioning", "running"]);

/**
 * Re-queue a failed job. The server clones the original's validated spec, so
 * nothing but the job id is needed. The returned job is the new one.
 */
export async function retryJob(id: string, getToken: GetToken): Promise<Response> {
  return apiFetch(`/api/jobs/${encodeURIComponent(id)}/retry`, getToken, {
    method: "POST",
  });
}

/**
 * Download an output through the authenticated API. Output URLs redirect to a
 * short-lived presigned link, so a bare `<a href>` would 401 without the Clerk
 * bearer token. Fetch first (which follows the redirect), then hand the blob to
 * the browser under its proper name.
 */
export async function downloadOutput(
  path: string,
  name: string,
  getToken: GetToken,
): Promise<void> {
  const res = await apiFetch(path, getToken);
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

/**
 * Fetch an authenticated output as a blob URL for `<video src>`. The download
 * route 302s to a short-lived presigned link, but the initial request needs the
 * Clerk bearer token — a bare `<video src>` would 401 because the browser does
 * not send Authorization with media requests. Caller MUST revoke the URL when
 * done; this returns it instead of revoking so the player can hold it.
 */
export async function streamOutput(
  path: string,
  getToken: GetToken,
): Promise<string> {
  const res = await apiFetch(path, getToken);
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * Collapse any error into at most two words for display. Job failures carry
 * FFmpeg/worker logs that are meaningless to a person; the UI shows "Render
 * failed" and keeps the detail out of the card.
 */
export function shortError(value: unknown): string {
  const text =
    value instanceof Error ? value.message : typeof value === "string" ? value : "";
  const words = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^A-Za-z]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.length === 0 ? "Something failed" : words.slice(0, 2).join(" ");
}

/** A server status is never interpolated into a class; unknown ones get a fixed class. */
export function statusClass(status: string): string {
  return Object.hasOwn(STATUS_LABEL, status) ? status : "unknown";
}

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? "Unknown status";
}

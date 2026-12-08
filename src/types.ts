/**
 * Domain types shared by the API and the GPU worker bootstrap.
 *
 * Isolation contract:
 *   - `user_id` is ALWAYS the Clerk `sub`, taken from a verified session token only.
 *   - `job_id` is ALWAYS a server-generated UUIDv4, never client-supplied.
 *   - Every storage key is derived server side from (user_id, job_id).
 */

/** Opaque, non-sequential identifiers. */
export type JobId = string; // UUIDv4
export type UserId = string; // Clerk `sub`

export type JobStatus =
  | "queued" // accepted, waiting for a GPU
  | "provisioning" // Vast.ai instance created, waiting for `running`
  | "running" // steps executing, one at a time
  | "uploading" // steps done, pushing artifacts to S3
  | "succeeded" // artifacts in S3, instance destroyed
  | "failed" // terminal error, instance destroyed
  | "canceled"; // user canceled, instance destroyed

export const TERMINAL_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  "succeeded",
  "failed",
  "canceled",
]);

/**
 * A single validated editing step. The `op` discriminant is the ONLY thing the
 * worker dispatches on; every field has been range-checked and coerced by
 * `steps.ts` before this object is persisted or sent to a GPU.
 */
export type EditStep =
  | { op: "trim"; step_id: string; start_s: number; end_s: number }
  | { op: "fit"; step_id: string; aspect: string; mode: "pad" | "crop" | "blur" }
  | { op: "look"; step_id: string; preset: LookPreset }
  | { op: "audio_clean"; step_id: string; preset: AudioPreset }
  | {
      op: "captions";
      step_id: string;
      srt_key: string | null;
      preset: CaptionPreset;
      /** Transcribe the audio on the GPU instead of reading an uploaded SRT. */
      transcribe?: boolean;
    }
  /** Internal plan-only step emitted by `planJob`; never accepted from a request. */
  | { op: "transcribe"; step_id: string }
  | {
      op: "graphics";
      step_id: string;
      template: string;
      title: string;
      start_s: number;
      duration_s: number;
    }
  | { op: "transition"; step_id: string; preset: string; duration_s: number }
  | { op: "speed"; step_id: string; factor: number }
  | { op: "deliver"; step_id: string; preset: string; fit: "pad" | "crop" };

export type LookPreset = "warm" | "cool" | "mono" | "vivid" | "sdr" | "none";
export type AudioPreset = "voice" | "denoise" | "voice+denoise" | "none";
export type CaptionPreset = "clean" | "bold" | "karaoke" | "none";

/** Fully validated, persisted job specification. Frozen at submit time. */
export interface JobSpec {
  source: { kind: "url"; url: string } | { kind: "upload"; key: string };
  steps: EditStep[];
  options: {
    /** Pass `--hw` to every re-encoding stage (NVENC on the GPU box). */
    gpu: boolean;
    codec: "h264" | "hevc" | "av1";
    quality: number; // CRF, 0..51
  };
}

export interface JobRow {
  job_id: JobId;
  user_id: UserId;
  status: JobStatus;
  spec_json: string;
  vast_instance_id: number | null;
  offer_id: number | null;
  attempts: number;
  error: string | null;
    manifest_json: string | null;
    artifact_bytes: number;
  created_at: string;
  updated_at: string;
}

export interface JobView {
  job_id: JobId;
  status: JobStatus;
  created_at: string;
  updated_at: string;
  error: string | null;
  progress: { step_index: number; step_total: number; label: string } | null;
  outputs: Array<{ kind: string; name: string; url: string; bytes: number }>;
}

export interface JobEventRow {
  job_id: JobId;
  seq: number;
  at: string;
  level: "info" | "warn" | "error";
  message: string;
}

/**
 * Storage key layout. The single source of truth: no client-supplied value
 * ever reaches a key, so a user can never address another user's prefix.
 */
export function jobPrefix(userId: UserId, jobId: JobId): string {
  return `users/${userId}/jobs/${jobId}/`;
}
export function inputKey(userId: UserId, jobId: JobId, name: string): string {
  return `${jobPrefix(userId, jobId)}input/${name}`;
}
export function outputKey(userId: UserId, jobId: JobId, name: string): string {
  return `${jobPrefix(userId, jobId)}out/${name}`;
}
export function logKey(userId: UserId, jobId: JobId, name: string): string {
  return `${jobPrefix(userId, jobId)}logs/${name}`;
}

/** Reject a key that tries to escape its own prefix. */
export function assertKeyOwnedBy(key: string, userId: UserId, jobId: JobId): void {
  const prefix = jobPrefix(userId, jobId);
  if (!key.startsWith(prefix) || key.includes("..") || key.includes("//")) {
    throw new Error(`storage key outside of job prefix: ${key}`);
  }
}
/** Shared API shapes between the Next.js client and the HookClip backend. */

export interface JobProgress {
  step_index: number;
  step_total: number;
  label: string;
}

export interface JobOutput {
  name: string;
  url: string; // job-relative; the server presigns it on download
}

export type JobStatus =
  | "queued"
  | "provisioning"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";

/** GET /api/jobs entry. Flat step_* fields are tolerated for old payloads. */
export interface Job {
  job_id: string;
  status: JobStatus;
  error: string | null;
  progress?: JobProgress | null;
  step_total?: number;
  step_index?: number;
  step_label?: string;
  outputs: JobOutput[];
  created_at: string;
}

/** POST /api/uploads/presign response. Server lists [primary, ...sidecars] in order. */
export interface PresignResponse {
  job_id: string;
  uploads: Array<{ name: string; key: string; url: string; content_type: string }>;
}

export interface EditStep {
  op: string;
  value: Record<string, unknown>;
}

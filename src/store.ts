/**
 * Job store.
 *
 * Isolation is enforced in SQL, not in handler code: every read/update used by
 * a request carries `WHERE user_id = $n AND job_id = $n`. A handler therefore
 * cannot accidentally return another user's job — the row simply does not
 * match. `getForUser` returns `null` (not "forbidden") so a probe cannot
 * distinguish "not yours" from "does not exist".
 *
 * Backed by PostgreSQL (Supabase or any Postgres 13+). The `JobStore` interface
 * is deliberately the only surface handlers see, so the storage engine can be
 * replaced again without touching a single route.
 *
 * TLS is configured *inside* `DATABASE_URL` (`?sslmode=require`), which the
 * driver parses itself. There is no separate SSL env key to keep in sync.
 */

import postgres from "postgres";
import type { JobEventRow, JobRow, JobSpec, JobStatus, JobView } from "./types.ts";
import { TERMINAL_STATUSES } from "./types.ts";

export interface NewJob {
  job_id: string;
  user_id: string;
  spec: JobSpec;
}

/**
 * Every method is async because the backing store is a network service. The
 * interface used to be synchronous when it was SQLite; making it async is what
 * forces every caller to decide what to do while the query is in flight, which
 * is why none of them were left accidentally blocking on a half-written row.
 */
export interface JobStore {
  create(job: NewJob): Promise<JobRow>;
  /** Owner-scoped read: returns null when the job does not exist OR is not yours. */
  getForUser(userId: string, jobId: string): Promise<JobRow | null>;
  listForUser(userId: string, limit: number): Promise<JobRow[]>;
  /** Owner-scoped delete; returns false when no row matched (missing or not yours). */
  deleteForUser(userId: string, jobId: string): Promise<boolean>;
  setStatus(
    jobId: string,
    status: JobStatus,
    patch?: Partial<Pick<JobRow, "vast_instance_id" | "offer_id" | "error">>,
  ): Promise<void>;
  bumpAttempts(jobId: string): Promise<number>;
  /**
   * Refresh `updated_at` for a job this process is still driving. `runJob`
   * beats this every few seconds for the whole lifetime of the job, so the
   * timestamp is a *lease*: an old stamp proves no process is driving the row,
   * whatever its status claims.
   */
  touch(jobId: string): Promise<void>;
  /**
   * Recover rows nobody is driving any more. A backend killed mid-job leaves
   * its row in `provisioning`/`running`/`uploading` forever; because the queue
   * is serialised per user, that single abandoned row silently starves every
   * later job of its owner. Stale rows are requeued, or failed outright when
   * their attempt budget is already spent. `keep` exempts jobs this process is
   * actively driving, so a slow query can never hand a live job to the sweep.
   */
  markStalledIfStale(olderThanMs: number, maxAttempts: number, keep: readonly string[]): Promise<JobRow[]>;
  /** Rows left in a live status, used by the reaper. */
  liveJobs(): Promise<JobRow[]>;
  appendEvent(jobId: string, level: JobEventRow["level"], message: string): Promise<void>;
  events(jobId: string, afterSeq: number, limit: number): Promise<JobEventRow[]>;
  progress(jobId: string): Promise<{ step_index: number; step_total: number; label: string } | null>;
  /** Written by the worker's progress beacon; never by a user request. */
  setProgress(jobId: string, stepIndex: number, stepTotal: number, label: string): Promise<void>;
  /** Persist/retrieve the worker manifest so a restart does not lose a job. */
  setManifest(jobId: string, manifestJson: string): Promise<void>;
  getManifest(jobId: string): Promise<string | null>;
  setArtifactBytes(jobId: string, bytes: number): Promise<void>;
  /** Owner-scoped instance bookkeeping, so a crash cannot leak a billing GPU. */
  trackInstance(
    vastInstanceId: number,
    jobId: string,
    userId: string,
    offerId: number | null,
  ): Promise<void>;
  markInstanceDestroyed(vastInstanceId: number): Promise<void>;
  undestroyedInstances(): Promise<
    Array<{ vast_instance_id: number; job_id: string; user_id: string; created_at: string }>
  >;
  /** Record an offer this job already rented and lost, so the ladder advances. */
  rejectOffer(jobId: string, offerId: number, reason: string): Promise<void>;
  /** Offer ids this job must not be placed on again. */
  rejectedOfferIds(jobId: string): Promise<number[]>;
  /** Derived view handed to the browser: no internal columns, no other users' data. */
  toView(row: JobRow): Promise<JobView>;

  /**
   * Remember which object keys a user may legitimately reference for a `job_id`
   * that has not been created yet. This is what closes the gap between
   * "presigned an upload" and "created the job": without it the client would
   * have to be trusted to hand back the right id.
   */
  reserveUpload(userId: string, jobId: string, filename: string, objectKey: string): Promise<void>;
  /** True when `objectKey` was reserved by this owner under this job. */
  isReservedUpload(userId: string, jobId: string, objectKey: string): Promise<boolean>;
  /** True when this owner presigned at least one upload under this job id. */
  hasAnyReservation(userId: string, jobId: string): Promise<boolean>;
  /** Every object key this owner reserved under this job id. */
  reservedUploadKeys(userId: string, jobId: string): Promise<Set<string>>;
}

/**
 * `TEXT` is used for the two JSON columns on purpose: `JSONB` normalises key
 * order and whitespace, and the job spec is asserted to round-trip byte for
 * byte. A `JSONB` column would quietly rewrite it.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  job_id           TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  status           TEXT NOT NULL,
  spec_json        TEXT NOT NULL,
  vast_instance_id INTEGER,
  offer_id         INTEGER,
  attempts         INTEGER NOT NULL DEFAULT 0,
  error            TEXT,
  manifest_json    TEXT,
  artifact_bytes   BIGINT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL,
  updated_at       TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_owner  ON jobs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status);

CREATE TABLE IF NOT EXISTS job_events (
  job_id  TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  at      TIMESTAMPTZ NOT NULL,
  level   TEXT NOT NULL,
  message TEXT NOT NULL,
  PRIMARY KEY (job_id, seq),
  FOREIGN KEY (job_id) REFERENCES jobs (job_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS job_progress (
  job_id     TEXT PRIMARY KEY,
  step_index INTEGER NOT NULL,
  step_total INTEGER NOT NULL,
  label      TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  FOREIGN KEY (job_id) REFERENCES jobs (job_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS instances (
  vast_instance_id INTEGER PRIMARY KEY,
  job_id           TEXT NOT NULL,
  user_id          TEXT NOT NULL,
  offer_id         INTEGER,
  created_at       TIMESTAMPTZ NOT NULL,
  destroyed_at     TIMESTAMPTZ,
  FOREIGN KEY (job_id) REFERENCES jobs (job_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS upload_reservations (
  user_id    TEXT NOT NULL,
  job_id     TEXT NOT NULL,
  filename   TEXT NOT NULL,
  object_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, job_id, filename)
);
CREATE INDEX IF NOT EXISTS upload_reservations_job ON upload_reservations (user_id, job_id);

-- Offers already rented and rejected for this job. Persisted so that a retry
-- picks the NEXT cheapest candidate instead of re-renting the machine that just
-- failed, and so a backend restart does not forget it.
CREATE TABLE IF NOT EXISTS job_offer_attempts (
  job_id   TEXT NOT NULL,
  offer_id INTEGER NOT NULL,
  reason   TEXT NOT NULL,
  at       TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (job_id, offer_id),
  FOREIGN KEY (job_id) REFERENCES jobs (job_id) ON DELETE CASCADE
);
`;

function nowIso(): string {
  return new Date().toISOString();
}

/** Raw row shape as Postgres.js returns it (timestamps become `Date`). */
type RawJob = Omit<JobRow, "created_at" | "updated_at" | "artifact_bytes"> & {
  created_at: Date | string;
  updated_at: Date | string;
  artifact_bytes: number | string;
};

type RawEvent = Omit<JobEventRow, "at"> & { at: Date | string };

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Postgres hands back `Date` for `timestamptz` and a *string* for `BIGINT`, so
 * every row is normalised at the boundary. Without this the API would serialise
 * `2024-01-01T00:00:00.000Z` as a second-precision `2024-01-01 00:00:00+00` and
 * `artifact_bytes` would reach the browser as `"1234"`.
 */
function toJobRow(raw: RawJob): JobRow {
  return {
    ...raw,
    artifact_bytes: Number(raw.artifact_bytes),
    created_at: toIso(raw.created_at),
    updated_at: toIso(raw.updated_at),
  };
}

function toEventRow(raw: RawEvent): JobEventRow {
  return { ...raw, at: toIso(raw.at) };
}

/** Postgres.js accepts `undefined` poorly; `null` is the only "absent" value. */
function nz<T>(value: T | null | undefined): T | null {
  return value === undefined ? null : value;
}

export interface PostgresStoreOptions {
  /**
   * Pin every connection to one schema. Used by the test suite so each run gets
   * a throwaway schema instead of touching the operator's real tables.
   */
  schema?: string;
  /** Connection pool size. One is enough for a single backend process. */
  max?: number;
  /** Disable prepared statements (needed behind a transaction-mode pooler). */
  prepare?: boolean;
}

type Sql = ReturnType<typeof postgres>;

export class PostgresJobStore implements JobStore {
  readonly sql: Sql;
  private readonly schema: string | undefined;

  constructor(connectionString = defaultDatabaseUrl(), options: PostgresStoreOptions = {}) {
    if (connectionString === "") {
      throw new Error(
        "DATABASE_URL is not set. Point it at your Supabase Postgres instance " +
          "(Project Settings -> Database -> Connection string).",
      );
    }
    this.schema = options.schema;
    this.sql = postgres(connectionString, {
      // Supabase's transaction pooler (pgbouncer) cannot hold server-side
      // prepared statements across requests; disabling them is always safe.
      prepare: options.prepare ?? false,
      max: options.max ?? 4,
      idle_timeout: 20,
      // Duplicate "relation already exists" notices during concurrent boot are
      // harmless because every table is created with IF NOT EXISTS.
      onnotice: () => {},
      ...(options.schema ? { connection: { search_path: options.schema } } : {}),
    });
  }

  /** Create the tables. Idempotent, so it is safe on every boot. */
  async migrate(): Promise<void> {
    if (this.schema) {
      await this.sql.unsafe(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(this.schema)}`);
    }
    await this.sql.unsafe(SCHEMA);
  }

  async close(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }

  // -------------------------------------------------------------------------
  // Jobs
  // -------------------------------------------------------------------------

  async create(job: NewJob): Promise<JobRow> {
    const at = nowIso();
    const rows = await this.sql<RawJob[]>`
      INSERT INTO jobs (job_id, user_id, status, spec_json, created_at, updated_at)
      VALUES (${job.job_id}, ${job.user_id}, 'queued', ${JSON.stringify(job.spec)},
              ${at}::timestamptz, ${at}::timestamptz)
      RETURNING *`;
    const row = rows[0];
    if (!row) throw new Error("job vanished after insert");
    await this.appendEvent(job.job_id, "info", "job accepted");
    return toJobRow(row);
  }

  async getForUser(userId: string, jobId: string): Promise<JobRow | null> {
    const rows = await this.sql<RawJob[]>`
      SELECT * FROM jobs WHERE user_id = ${userId} AND job_id = ${jobId}`;
    return rows[0] ? toJobRow(rows[0]) : null;
  }

  async deleteForUser(userId: string, jobId: string): Promise<boolean> {
    // Every child table but upload_reservations cascades on jobs; that one has
    // no FK, so it is cleared by hand inside the same transaction.
    return this.sql.begin(async (tx) => {
      await tx`DELETE FROM upload_reservations WHERE user_id = ${userId} AND job_id = ${jobId}`;
      const rows = await tx<Array<{ job_id: string }>>`
        DELETE FROM jobs WHERE user_id = ${userId} AND job_id = ${jobId} RETURNING job_id`;
      return rows.length > 0;
    });
  }

  async listForUser(userId: string, limit = 50): Promise<JobRow[]> {
    const capped = Math.min(Math.max(1, limit), 200);
    const rows = await this.sql<RawJob[]>`
      SELECT * FROM jobs WHERE user_id = ${userId}
      ORDER BY created_at DESC, job_id DESC LIMIT ${capped}`;
    return rows.map(toJobRow);
  }

  /** Internal only: the queue/reaper addresses jobs by id, never by owner. */
  async getAny(jobId: string): Promise<JobRow | null> {
    const rows = await this.sql<RawJob[]>`SELECT * FROM jobs WHERE job_id = ${jobId}`;
    return rows[0] ? toJobRow(rows[0]) : null;
  }

  async setStatus(
    jobId: string,
    status: JobStatus,
    patch: Partial<Pick<JobRow, "vast_instance_id" | "offer_id" | "error">> = {},
  ): Promise<void> {
    // The terminal guard lives in the WHERE clause so a late worker beacon can
    // never resurrect a job that already succeeded, failed or was cancelled.
    await this.sql`
      UPDATE jobs SET status = ${status}, updated_at = ${nowIso()}::timestamptz,
        vast_instance_id = COALESCE(${nz(patch.vast_instance_id)}::integer, vast_instance_id),
        offer_id         = COALESCE(${nz(patch.offer_id)}::integer, offer_id),
        error            = COALESCE(${nz(patch.error)}::text, error)
      WHERE job_id = ${jobId} AND status NOT IN ('succeeded','failed','canceled')`;
  }

  async bumpAttempts(jobId: string): Promise<number> {
    const rows = await this.sql<Array<{ attempts: number }>>`
      UPDATE jobs SET attempts = attempts + 1, updated_at = ${nowIso()}::timestamptz
      WHERE job_id = ${jobId} RETURNING attempts`;
    return rows[0]?.attempts ?? 0;
  }

  /** Renew the lease. Cheap enough to call every few seconds from the runner. */
  async touch(jobId: string): Promise<void> {
    await this.sql`
      UPDATE jobs SET updated_at = ${nowIso()}::timestamptz
      WHERE job_id = ${jobId} AND status NOT IN ('succeeded','failed','canceled')`;
  }

  /**
   * Take over rows whose lease expired.
   *
   * The status filter matters as much as the age filter: a `queued` row is
   * *supposed* to be motionless, so it is not a candidate. Only the three
   * statuses that are only ever written by a live `runJob` are swept, and the
   * caller passes the ids it is driving so an expired lease on a job that is
   * merely slow (a 20 GB download with no beacon yet) is left alone.
   */
  async markStalledIfStale(
    olderThanMs: number,
    maxAttempts: number,
    keep: readonly string[] = [],
  ): Promise<JobRow[]> {
    const cutoff = new Date(Date.now() - Math.max(0, olderThanMs)).toISOString();
    // Tagged template params cannot express a variable-length id list, so the
    // exemption is a single NULL-safe comparison against an array parameter.
    const rows = await this.sql<RawJob[]>`
      UPDATE jobs
         SET status = CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'queued' END,
             error  = CASE WHEN attempts >= ${maxAttempts}
                           THEN 'the worker stopped reporting and the attempt budget is spent'
                           ELSE 'recovered after the runner stopped heartbeating; requeued' END,
             updated_at = ${nowIso()}::timestamptz
       WHERE status IN ('provisioning','running','uploading')
         AND updated_at < ${cutoff}::timestamptz
         AND NOT (job_id = ANY(${keep}::text[]))
      RETURNING *`;
    return rows.map(toJobRow);
  }

  async liveJobs(): Promise<JobRow[]> {
    const rows = await this.sql<RawJob[]>`
      SELECT * FROM jobs
      WHERE status IN ('queued','provisioning','running','uploading')
      ORDER BY created_at ASC`;
    return rows.map(toJobRow);
  }

  /** Only one live job per user: the queue serialises per user, not just per job. */
  async liveJobsForUser(userId: string): Promise<JobRow[]> {
    const rows = await this.sql<RawJob[]>`
      SELECT * FROM jobs WHERE user_id = ${userId}
        AND status IN ('queued','provisioning','running','uploading')
      ORDER BY created_at ASC`;
    return rows.map(toJobRow);
  }

  // -------------------------------------------------------------------------
  // Events and progress
  // -------------------------------------------------------------------------

  async appendEvent(jobId: string, level: JobEventRow["level"], message: string): Promise<void> {
    // The sequence number is per job and computed in the same statement, so a
    // reader never sees a gap. Under READ COMMITTED two beacons arriving
    // together would both read the same `MAX(seq)` and collide on the primary
    // key, so the read+insert is wrapped in a transaction guarded by a
    // per-job advisory lock. The lock is scoped to this transaction and keyed
    // by the job id, so unrelated jobs still append in parallel.
    await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${jobId}))`;
      await tx`
        INSERT INTO job_events (job_id, seq, at, level, message)
        VALUES (${jobId},
                (SELECT COALESCE(MAX(seq), 0) + 1 FROM job_events WHERE job_id = ${jobId}),
                ${nowIso()}::timestamptz, ${level}, ${message.slice(0, 2000)})`;
    });
  }

  async events(jobId: string, afterSeq = 0, limit = 200): Promise<JobEventRow[]> {
    const capped = Math.min(Math.max(1, limit), 500);
    const rows = await this.sql<RawEvent[]>`
      SELECT * FROM job_events WHERE job_id = ${jobId} AND seq > ${afterSeq}
      ORDER BY seq ASC LIMIT ${capped}`;
    return rows.map(toEventRow);
  }

  async setProgress(
    jobId: string,
    stepIndex: number,
    stepTotal: number,
    label: string,
  ): Promise<void> {
    await this.sql`
      INSERT INTO job_progress (job_id, step_index, step_total, label, updated_at)
      VALUES (${jobId}, ${stepIndex}, ${stepTotal}, ${label.slice(0, 200)}, ${nowIso()}::timestamptz)
      ON CONFLICT (job_id) DO UPDATE SET
        step_index = excluded.step_index,
        step_total = excluded.step_total,
        label      = excluded.label,
        updated_at = excluded.updated_at`;
  }

  async progress(
    jobId: string,
  ): Promise<{ step_index: number; step_total: number; label: string } | null> {
    const rows = await this.sql<Array<{ step_index: number; step_total: number; label: string }>>`
      SELECT step_index, step_total, label FROM job_progress WHERE job_id = ${jobId}`;
    const row = rows[0];
    if (!row) return null;
    return { step_index: row.step_index, step_total: row.step_total, label: row.label };
  }

  // -------------------------------------------------------------------------
  // Instances
  // -------------------------------------------------------------------------

  async trackInstance(
    vastInstanceId: number,
    jobId: string,
    userId: string,
    offerId: number | null,
  ): Promise<void> {
    await this.sql`
      INSERT INTO instances (vast_instance_id, job_id, user_id, offer_id, created_at)
      VALUES (${vastInstanceId}, ${jobId}, ${userId}, ${nz(offerId)}::integer,
              ${nowIso()}::timestamptz)
      ON CONFLICT (vast_instance_id) DO NOTHING`;
  }

  async markInstanceDestroyed(vastInstanceId: number): Promise<void> {
    await this.sql`
      UPDATE instances SET destroyed_at = ${nowIso()}::timestamptz
      WHERE vast_instance_id = ${vastInstanceId}`;
  }

  /**
   * Instances this process believes are still billing. The caller applies its
   * own grace period, because "old enough to be suspicious" is a policy call.
   */
  async undestroyedInstances(): Promise<
    Array<{ vast_instance_id: number; job_id: string; user_id: string; created_at: string }>
  > {
    const rows = await this.sql<
      Array<{ vast_instance_id: number; job_id: string; user_id: string; created_at: Date | string }>
    >`
      SELECT vast_instance_id, job_id, user_id, created_at FROM instances
      WHERE destroyed_at IS NULL ORDER BY created_at ASC`;
    return rows.map((r) => ({
      vast_instance_id: r.vast_instance_id,
      job_id: r.job_id,
      user_id: r.user_id,
      created_at: toIso(r.created_at),
    }));
  }

  // -------------------------------------------------------------------------
  // Offer ladder
  // -------------------------------------------------------------------------

  /** Remember that this job already burned this offer, so the ladder moves on. */
  async rejectOffer(jobId: string, offerId: number, reason: string): Promise<void> {
    await this.sql`
      INSERT INTO job_offer_attempts (job_id, offer_id, reason, at)
      VALUES (${jobId}, ${offerId}, ${reason.slice(0, 300)}, ${nowIso()}::timestamptz)
      ON CONFLICT (job_id, offer_id) DO UPDATE SET
        reason = excluded.reason,
        at     = excluded.at`;
  }

  async rejectedOfferIds(jobId: string): Promise<number[]> {
    const rows = await this.sql<Array<{ offer_id: number }>>`
      SELECT offer_id FROM job_offer_attempts WHERE job_id = ${jobId}`;
    return rows.map((r) => r.offer_id);
  }

  // -------------------------------------------------------------------------
  // Manifest and artifact size
  // -------------------------------------------------------------------------

  /**
   * Persist the worker manifest so the GPU pulls it from the store rather than
   * from process memory, which keeps a backend restart from losing a job.
   */
  async setManifest(jobId: string, manifestJson: string): Promise<void> {
    await this.sql`
      UPDATE jobs SET manifest_json = ${manifestJson}, updated_at = ${nowIso()}::timestamptz
      WHERE job_id = ${jobId}`;
  }

  async getManifest(jobId: string): Promise<string | null> {
    const rows = await this.sql<Array<{ manifest_json: string | null }>>`
      SELECT manifest_json FROM jobs WHERE job_id = ${jobId}`;
    return rows[0]?.manifest_json ?? null;
  }

  /** Real artifact size once the worker reports it, so the UI can show it. */
  async setArtifactBytes(jobId: string, bytes: number): Promise<void> {
    await this.sql`
      UPDATE jobs SET artifact_bytes = ${Math.max(0, Math.round(bytes))},
        updated_at = ${nowIso()}::timestamptz
      WHERE job_id = ${jobId}`;
  }

  // -------------------------------------------------------------------------
  // Upload reservations
  // -------------------------------------------------------------------------

  async reserveUpload(
    userId: string,
    jobId: string,
    filename: string,
    objectKey: string,
  ): Promise<void> {
    await this.sql`
      INSERT INTO upload_reservations (user_id, job_id, filename, object_key, created_at)
      VALUES (${userId}, ${jobId}, ${filename}, ${objectKey}, ${nowIso()}::timestamptz)
      ON CONFLICT (user_id, job_id, filename) DO UPDATE SET
        object_key = excluded.object_key,
        created_at = excluded.created_at`;
  }

  async isReservedUpload(userId: string, jobId: string, objectKey: string): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1 AS ok FROM upload_reservations
      WHERE user_id = ${userId} AND job_id = ${jobId} AND object_key = ${objectKey}
      LIMIT 1`;
    return rows.length > 0;
  }

  async hasAnyReservation(userId: string, jobId: string): Promise<boolean> {
    const rows = await this.sql`
      SELECT 1 AS ok FROM upload_reservations
      WHERE user_id = ${userId} AND job_id = ${jobId} LIMIT 1`;
    return rows.length > 0;
  }

  /**
   * Every key reserved for this job, in one round trip. The validator is
   * deliberately synchronous — it is a pure function of the request body — so
   * the reservation set is fetched up front and handed to it as a predicate.
   */
  async reservedUploadKeys(userId: string, jobId: string): Promise<Set<string>> {
    const rows = await this.sql<Array<{ object_key: string }>>`
      SELECT object_key FROM upload_reservations WHERE user_id = ${userId} AND job_id = ${jobId}`;
    return new Set(rows.map((r) => r.object_key));
  }

  // -------------------------------------------------------------------------
  // View
  // -------------------------------------------------------------------------

  async toView(row: JobRow): Promise<JobView> {
    const finished = TERMINAL_STATUSES.has(row.status);
    return {
      job_id: row.job_id,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      error: row.error,
      progress: finished ? null : await this.progress(row.job_id),
      outputs: row.status === "succeeded" ? outputsFor(row) : [],
    };
  }
}

/** `DATABASE_URL` wins; tests use their own throwaway database. */
export function defaultDatabaseUrl(): string {
  return (process.env.DATABASE_URL ?? "").trim();
}

/** Blank means "no test database configured" — the suite then skips loudly. */
export function testDatabaseUrl(): string {
  return (process.env.TEST_DATABASE_URL ?? "").trim() || defaultDatabaseUrl();
}

/** Identifiers cannot be parameterised, so they are validated then quoted. */
export function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

/**
 * Output artifacts are addressed by a job-relative route. The handler resolves
 * the S3 key from the *verified* user, so no owner identifier travels in the URL
 * at all and a shared link cannot be re-pointed at someone else's object.
 */
function outputsFor(row: JobRow): JobView["outputs"] {
  const base = `/api/jobs/${encodeURIComponent(row.job_id)}/download`;
  return [
    { kind: "video", name: "result.mp4", url: `${base}/result.mp4`, bytes: row.artifact_bytes },
    { kind: "log", name: "worker.log", url: `${base}/worker.log`, bytes: 0 },
  ];
}
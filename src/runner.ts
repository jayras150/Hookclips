/**
 * Job runner: sequential steps, one job at a time per user.
 *
 * Lifecycle of a single job:
 *
 *   queued -> provisioning -> running -> uploading -> succeeded
 *                  |            |           |
 *                  +------------+-----------+--> failed
 *
 * Invariants this module exists to guarantee:
 *
 *  1. **Every instance dies.** `runJob` has a `finally` that destroys the
 *     instance, and `reapOrphans` sweeps anything the store still believes is
 *     billing. Vast charges by the second, so an orphan is a money leak.
 *  2. **One live job per user.** A user's later jobs stay `queued` until the
 *     first reaches a terminal state, so one tenant cannot drain the account's
 *     GPU quota.
 *  3. **Strictly sequential steps.** The worker runs the argv chain one process
 *     at a time; nothing inside a job is parallelised.
 *  4. **No cross-user state.** Everything is keyed by `job_id`, and every row
 *     read is owner-scoped by the store.
 */

import { planJob, toCommand } from "./steps.ts";
import { logKey, outputKey, TERMINAL_STATUSES, type JobRow, type JobSpec } from "./types.ts";
import type { JobStore } from "./store.ts";
import { buildOnstart, VastError, type Offer, type VastClient } from "./vast.ts";
import type { StorageClient } from "./storage.ts";
import { signWorkerToken } from "./callback.ts";

export interface RunnerConfig {
  /** Image that already contains ffmpeg 6.1+, yt-dlp and ffmpeg-skill. */
  image: string;
  /** Empty array = any GPU, as long as it satisfies the filters and the price. */
  gpuNames: string[];
  /** Inclusive ceiling, in $/hour. Never rent above this. */
  maxPricePerHour: number;
  /** Hard floor on the host's CPU cores (FFmpeg steps are CPU-bound). */
  minCpuCores: number;
  /** Hard floor on host disk, in GB. Must cover the worker scratch volume. */
  minDiskGb: number;
  minInetUpMbps: number;
  minInetDownMbps: number;
  /** Cheapest hosts are often flaky; below this the host is not worth a boot. */
  minReliability: number;
  /**
   * CUDA runtime the host driver supports. ffmpeg 9.1's NVENC SDK 13.1 is
   * refused by 13.0 hosts, which then encode on the CPU; 13.1 is the floor.
   */
  minCuda: number;
  diskGb: number;
  /** Give up waiting for an instance to reach `running`. */
  bootTimeoutMs: number;
  /** Give up waiting for the worker to report a terminal state. */
  jobTimeoutMs: number;
  /** Validity of the presigned storage URLs handed to the worker. */
  presignTtlSeconds: number;
  /** Attempts before a job is declared terminally failed. */
  maxAttempts: number;
  /** Lease age above which a non-queued job is assumed abandoned and swept. */
  staleJobMs: number;
}

/**
 * `WORKER_GPUS=any` (or empty) means "no GPU-name constraint". A blank value is
 * not an option: `.env` completeness is a hard gate, so the sentinel is explicit.
 */
function parseGpuNames(raw: string | undefined): string[] {
  const text = (raw ?? "any").trim();
  if (text === "" || text.toLowerCase() === "any") return [];
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const DEFAULT_RUNNER_CONFIG: RunnerConfig = {
  // A plain public CUDA runtime image, deliberately: the bootstrap provisions
  // python3, curl, FFmpeg, yt-dlp and ffmpeg-skill for itself, so no private
  // registry is needed to run a job. This is the image that chain was proven on.
  image: process.env.WORKER_IMAGE ?? "nvidia/cuda:12.4.1-runtime-ubuntu22.04",
  gpuNames: parseGpuNames(process.env.WORKER_GPUS),
  maxPricePerHour: envNum("WORKER_MAX_PRICE", 0.13),
  minCpuCores: envNum("WORKER_MIN_CPU_CORES", 8),
  minDiskGb: envNum("WORKER_MIN_DISK_GB", 40),
  minInetUpMbps: envNum("WORKER_MIN_INET_UP", 300),
  minInetDownMbps: envNum("WORKER_MIN_INET_DOWN", 300),
  minReliability: envNum("WORKER_MIN_RELIABILITY", 0.95),
  minCuda: envNum("WORKER_MIN_CUDA", 13.1),
  diskGb: envNum("WORKER_DISK_GB", 40),
  bootTimeoutMs: envNum("WORKER_BOOT_TIMEOUT_MS", 10 * 60 * 1000),
  jobTimeoutMs: envNum("WORKER_JOB_TIMEOUT_MS", 90 * 60 * 1000),
  presignTtlSeconds: envNum("WORKER_PRESIGN_TTL", 21600),
  maxAttempts: envNum("WORKER_MAX_ATTEMPTS", 3),
  /**
   * How long a job's lease may sit unrenewed before the sweep assumes nobody is
   * driving it. This has to clear the longest legitimate beacon-less stretch of
   * a healthy job: the worker downloads its source *before* the step loop, and
   * the first progress beacon only fires inside it. A 2 GB upload on a slow
   * host therefore looks exactly like a dead job up to the moment it reports
   * in, so the default is generous rather than tight. Requeueing a live job
   * duplicates its GPU spend, which costs far more than a few extra minutes of
   * a blocked queue slot.
   */
  staleJobMs: envNum("WORKER_STALE_JOB_MS", 12 * 60 * 1000),
};

export class RunnerError extends Error {
  /** Fatal errors are not retried (no offers, bad image, unusable spec). */
  readonly fatal: boolean;
  constructor(message: string, fatal = false) {
    super(message);
    this.name = "RunnerError";
    this.fatal = fatal;
  }
}

/**
 * Statuses meaning "that offer no longer exists". A 410 (`no_such_ask`) is the
 * normal one: Vast issues a fresh ask id per listing, so the cheapest offers
 * churn between the search and the rent. None of these means a machine failed,
 * so none of them may consume a retry attempt — the job simply tries the next
 * rung of the same ladder.
 */
const GONE_ASK_STATUSES = new Set([400, 404, 410]);

/**
 * The manifest the worker executes. It is the only channel between backend and
 * GPU, and it deliberately holds no cloud credentials — only presigned,
 * job-scoped URLs and the pre-validated argv chain.
 */
export interface WorkerManifest {
  job_id: string;
  source: { kind: "url"; url: string } | { kind: "upload"; download_url: string };
  /** Extra files to stage into the job's `staged/` directory (name -> URL). */
  staged: Record<string, string>;
  steps: Array<{
    index: number;
    script: string;
    args: string[];
    produces: string | null;
    label: string;
  }>;
  uploads: Record<string, { url: string; content_type?: string }>;
  progress_url: string;
  finish_url: string;
  artifact_url: string;
}

export class JobRunner {
  private readonly store: JobStore;
  private readonly vast: VastClient;
  private readonly storage: StorageClient;
  private readonly cfg: RunnerConfig;
  private readonly baseUrl: string;
  private readonly inflight = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: {
    store: JobStore;
    vast: VastClient;
    storage: StorageClient;
    config?: Partial<RunnerConfig>;
    /** Public URL the GPU instance can reach this backend on. */
    baseUrl?: string;
  }) {
    this.store = deps.store;
    this.vast = deps.vast;
    this.storage = deps.storage;
    this.cfg = { ...DEFAULT_RUNNER_CONFIG, ...deps.config };
    this.baseUrl = (deps.baseUrl ?? process.env.PUBLIC_BASE_URL ?? "[PUBLIC_BASE_URL]").replace(/\/+$/, "");
  }

  start(intervalMs = 5000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch(() => {
        /* a failed tick is retried on the next one */
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One scheduling pass: sweep dead work, then admit queued work. */
  async tick(): Promise<void> {
    // Sweeps first: requeueing a stranded row in the same pass lets it be
    // admitted immediately instead of waiting a full interval.
    await this.reapOrphans();
    await this.settleStranded();

    const live = await this.store.liveJobs();
    const busyUsers = new Set(live.filter((j) => j.status !== "queued").map((j) => j.user_id));

    for (const job of live) {
      if (job.status !== "queued") continue;
      if (this.inflight.has(job.job_id)) continue;
      if (busyUsers.has(job.user_id)) continue;
      busyUsers.add(job.user_id);
      this.inflight.add(job.job_id);
      void this.runJob(job).finally(() => this.inflight.delete(job.job_id));
    }
  }

  /**
   * Destroy instances the store believes are still billing but that no live job
   * is driving. This is the backstop for a backend crash mid-job, which would
   * otherwise leave a GPU rendering forever on the operator's bill.
   */
  private async reapOrphans(): Promise<void> {
    const liveJobs = new Set((await this.store.liveJobs()).map((j) => j.job_id));

    for (const row of await this.store.undestroyedInstances()) {
      // Owned by a job this process is actively driving: leave it alone.
      if (liveJobs.has(row.job_id) && this.inflight.has(row.job_id)) continue;
      // A fresh row may be between `createInstance` and its caller's tracking.
      if (Date.now() - Date.parse(row.created_at) < 60_000) continue;

      try {
        await this.vast.destroyInstance(row.vast_instance_id);
        await this.store.markInstanceDestroyed(row.vast_instance_id);
        await this.store.appendEvent(
          row.job_id,
          "warn",
          `watchdog destroyed orphaned instance ${row.vast_instance_id}`,
        );
      } catch {
        // Keep the row undestroyed so the next pass retries.
      }
    }
  }

  // -------------------------------------------------------------------------
  // One job
  // -------------------------------------------------------------------------

  private async runJob(job: JobRow): Promise<void> {
    let instanceId: number | null = null;
    let rentedOfferId: number | null = null;
    // The lease is renewed for the whole life of this function, `awaitTerminal`
    // included, so a slow render never looks abandoned to `settleStranded`.
    const heartbeat = this.startHeartbeat(job.job_id);

    try {
      const spec = JSON.parse(job.spec_json) as JobSpec;
        await this.store.setStatus(job.job_id, "provisioning");

      // Persist the manifest before renting: the worker fetches it over HTTPS,
      // so the backend can restart without losing an in-flight job's plan.
        await this.store.setManifest(job.job_id, JSON.stringify(this.buildManifest(job, spec)));

        const rented = await this.rent(job);
        const offer = rented.offer;
        rentedOfferId = offer.id;
        instanceId = rented.instanceId;

      await this.store.trackInstance(instanceId, job.job_id, job.user_id, offer.id);
        await this.store.setStatus(job.job_id, "provisioning", {
        vast_instance_id: instanceId,
        offer_id: offer.id,
      });
        await this.store.appendEvent(job.job_id, "info", `instance ${instanceId} created`);

      const info = await this.vast.waitUntilRunning(instanceId, { timeoutMs: this.cfg.bootTimeoutMs });
        await this.store.appendEvent(
        job.job_id,
        "info",
        `instance ${instanceId} running on ${info.gpu_name ?? "gpu"}`,
      );
        await this.store.setStatus(job.job_id, "running");

      await this.awaitTerminal(job);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
        const attempts = await this.store.bumpAttempts(job.job_id);
      const retryable =
        (err instanceof RunnerError ? !err.fatal : true) && attempts < this.cfg.maxAttempts;

        await this.store.appendEvent(job.job_id, "error", message);
        await this.attachBootstrapLog(job);

      // A host that already burned this job must not be rented again, whether
      // the failure was a dead machine or a bad image; only a *fresh* host is
        // worth another attempt. Recording it here means a backend restart still
        // remembers.
      if (rentedOfferId !== null) {
          await this.store.rejectOffer(job.job_id, rentedOfferId, message);
      }

      if (retryable) {
          await this.store.appendEvent(job.job_id, "warn", `attempt ${attempts} failed, requeueing`);
          await this.store.setStatus(job.job_id, "queued", { vast_instance_id: null, error: message });
      } else {
          await this.store.setStatus(job.job_id, "failed", { error: message });
      }
    } finally {
      clearInterval(heartbeat);
      if (instanceId !== null) await this.destroyInstance(instanceId, job.job_id);
    }
  }

  /**
   * Renew a job's lease while this process drives it. The interval is short
   * relative to `staleJobMs` so a single dropped renewal is harmless, and the
   * timer is unref'd and cleared in the same `finally` that destroys the
   * instance -- a finished job must not keep the event loop alive.
   */
  private startHeartbeat(jobId: string): NodeJS.Timeout {
    const everyMs = Math.max(5_000, Math.min(60_000, Math.floor(this.cfg.staleJobMs / 3)));
    const timer = setInterval(() => {
      this.store.touch(jobId).catch(() => {
        /* the next beat retries; a lost beat only ages the lease */
      });
    }, everyMs);
    timer.unref?.();
    return timer;
  }

  /**
   * Requeue work nobody is driving any more.
   *
   * Per-user serialisation means a single abandoned row starves its owner
   * forever: a backend killed mid-job leaves `running` behind, no process ever
   * writes it again, and the queue gate reads that as "this user is busy". The
   * row must therefore be taken back, not just its instance reaped.
   *
   * Safe because `runJob` heartbeats for its entire lifetime and this process
   * passes its own inflight ids as `keep` -- a job that is merely slow still
   * has a fresh lease and is never touched.
   */
  private async settleStranded(): Promise<void> {
    let recovered: JobRow[];
    try {
      recovered = await this.store.markStalledIfStale(
        this.cfg.staleJobMs,
        this.cfg.maxAttempts,
        [...this.inflight],
      );
    } catch {
      // A sweep failure must not take down the admission pass that ran before it.
      return;
    }

    for (const row of recovered) {
      const exhausted = row.status === "failed";
      await this.store
        .appendEvent(
          row.job_id,
          exhausted ? "error" : "warn",
          exhausted
            ? "worker stopped reporting and the attempt budget is spent; job failed"
            : "worker stopped reporting; job requeued",
        )
        .catch(() => {
          /* the requeue itself already landed; a lost event is cosmetic */
        });
    }
  }

  /**
   * The ladder for one attempt: every offer under the ceiling, cheapest first,
   * minus the hosts that have already burned this job.
   */
  private async pickOffers(jobId: string): Promise<Offer[]> {
    const rejected = new Set(await this.store.rejectedOfferIds(jobId));
    const offers = await this.vast.searchOffers({
      gpuNames: this.cfg.gpuNames,
      maxPricePerHour: this.cfg.maxPricePerHour,
      minCpuCores: this.cfg.minCpuCores,
      minDiskGb: this.cfg.minDiskGb,
      minInetUpMbps: this.cfg.minInetUpMbps,
      minInetDownMbps: this.cfg.minInetDownMbps,
      minReliability: this.cfg.minReliability,
      minCuda: this.cfg.minCuda,
      // Enough candidates to climb the ladder through several dead hosts
      // without ever needing a machine above the price ceiling.
      limit: 50,
    });
    // `searchOffers` is ordered by dph_total ascending, so this is literally
    // "cheapest first". An offer is only skipped when it was actually rented
    // and lost, so a plain retry can never re-rent the machine that just died.
    const ladder = offers.filter((o) => !rejected.has(o.id));
    if (ladder.length === 0) {
      throw new RunnerError(
        rejected.size > 0
          ? `no GPU offer left under $${this.cfg.maxPricePerHour}/h: ${rejected.size} candidate(s) already failed for this job`
          : `no GPU offer matched the $${this.cfg.maxPricePerHour}/h ceiling, ${this.cfg.minCpuCores} CPU cores, ${this.cfg.minDiskGb} GB disk, CUDA ${this.cfg.minCuda} driver and ${this.cfg.minInetUpMbps}/${this.cfg.minInetDownMbps} Mbps network floors`,
        true,
      );
    }
    return ladder;
  }

  /**
   * Climb the price ladder inside one attempt.
   *
   * The cheapest offers are the ones most likely to be already gone: Vast
   * answers `410 no_such_ask` for an ask that was rented or withdrawn between
   * the search and the PUT. Treating that as a failed attempt would let the
   * three most volatile rungs exhaust the retry budget and fail a job that a
   * merely *next-priced* host would have run, so a dead ask just advances to
   * the next candidate under the same ceiling. Only a host that was really
   * rented and then failed counts against `maxAttempts`.
   */
    private async rent(job: JobRow): Promise<{ offer: Offer; instanceId: number }> {
      const offers = await this.pickOffers(job.job_id);
      let stale = 0;
      let lastError: Error | null = null;

      for (const offer of offers) {
        await this.store.appendEvent(
          job.job_id,
          "info",
          `renting ${offer.gpu_name} at $${offer.dph_total.toFixed(3)}/h (` +
            `${offer.cpu_cores ?? "?"} cores, ${offer.disk_space ?? "?"} GB disk, ` +
            `${offer.inet_down ?? "?"} Mbps down)`,
        );
        try {
          const instanceId = await this.vast.createInstance({
            offer_id: offer.id,
            image: this.cfg.image,
            // The label carries the job id so an instance can be matched to its
            // job even after a backend restart with empty in-memory state.
            label: `hookclip job:${job.job_id}`,
            disk_gb: this.cfg.diskGb,
            runtype: "ssh_direct",
            onstart: buildOnstart({
              scriptUrl: `${this.baseUrl}/api/worker/${job.job_id}/bootstrap?token=${encodeURIComponent(
                signWorkerToken(job.job_id),
              )}`,
              jobId: job.job_id,
            }),
            env: {
              HOOKCLIP_JOB_ID: job.job_id,
              HOOKCLIP_MANIFEST_URL: this.manifestUrl(job.job_id),
              // The bootstrap's own stdout is otherwise only readable with SSH,
              // which leaves a stalled instance completely opaque. Ship a
              // presigned PUT so provisioning failures come back on their own.
              HOOKCLIP_BOOTLOG_URL: this.storage.presign(
                "PUT",
                logKey(job.user_id, job.job_id, "bootstrap.log"),
                this.cfg.presignTtlSeconds,
              ),
            },
            price_per_hour: Math.min(offer.dph_total * 1.2, this.cfg.maxPricePerHour),
          });
          return { offer, instanceId };
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          if (!(err instanceof VastError) || !GONE_ASK_STATUSES.has(err.status)) throw err;
          // Nothing was rented, so nothing was spent: remember the dead listing so
          // later attempts skip it, and try the next-cheapest rung right away.
          stale += 1;
          await this.store.rejectOffer(job.job_id, offer.id, `ask gone (${err.status})`);
        await this.store.appendEvent(
          job.job_id,
            "warn",
            `offer ${offer.id} was already taken; trying the next cheapest`,
        );
      }
      }

      // Every rung was stale. That says nothing about the next search, which will
      // list a different set of asks, so this stays retryable.
      throw new RunnerError(
        `all ${offers.length} offer(s) under $${this.cfg.maxPricePerHour}/h were already taken` +
          (lastError ? ` (last error: ${lastError.message})` : ""),
      );
    }

  /**
   * Block until the worker reports a terminal status, or it stalls, or the
   * overall budget is exhausted. The worker's progress beacons are what make a
   * long render distinguishable from a hung one.
   */
  private async awaitTerminal(job: JobRow): Promise<void> {
    const deadline = Date.now() + this.cfg.jobTimeoutMs;
    const stallLimit = Math.max(Math.floor(this.cfg.jobTimeoutMs / 3), 5 * 60 * 1000);
    let lastStep = -1;
    let lastChange = Date.now();

    for (;;) {
          const row = await this.store.getForUser(job.user_id, job.job_id);
      if (!row) throw new RunnerError("job disappeared while running", true);
      if (TERMINAL_STATUSES.has(row.status)) return;

          const prog = await this.store.progress(job.job_id);
      if (prog && prog.step_index !== lastStep) {
        lastStep = prog.step_index;
        lastChange = Date.now();
      }

      const stalledMs = Date.now() - lastChange;
      if (stalledMs > stallLimit) {
        throw new RunnerError(`no progress for ${Math.round(stalledMs / 60000)} minutes`);
      }
      if (Date.now() > deadline) {
        throw new RunnerError("job exceeded its overall time budget");
      }
      await sleep(4000);
    }
  }

  /**
   * The worker's bootstrap log is the only window into a host that never
   * reported in: the provisioner installs ffmpeg and fetches the manifest
   * before a single step runs, and every failure there is invisible to the job
   * otherwise. Best-effort by design -- a job that already failed must not fail
   * again because a diagnostic is missing.
   */
  private async attachBootstrapLog(job: JobRow): Promise<void> {
    try {
      const raw = await this.storage.getObject(logKey(job.user_id, job.job_id, "bootstrap.log"));
      const text = new TextDecoder().decode(raw).trim();
      if (!text) return;
      // The tail is what matters; the header lines are always the same.
      const lines = text.split(/\r?\n/).slice(-12);
      await this.store.appendEvent(job.job_id, "info", `worker log:\n${lines.join("\n")}`);
    } catch {
      // No log uploaded: the instance died before the flush trap could run.
    }
  }

  /** Always destroy; a destroy failure must never mask the job's outcome. */
  private async destroyInstance(instanceId: number, jobId: string): Promise<void> {
    try {
      const result = await this.vast.destroyInstance(instanceId);
      await this.store.markInstanceDestroyed(instanceId);
      await this.store.appendEvent(
        jobId,
        "info",
        result.alreadyGone
          ? `instance ${instanceId} already gone`
          : `instance ${instanceId} destroyed`,
      );
    } catch (err) {
      // Leaving the row undestroyed is deliberate: the watchdog keeps retrying,
      // which is what protects against an unbounded GPU bill.
      const message = err instanceof Error ? err.message : String(err);
      await this.store.appendEvent(jobId, "error", `could not destroy instance ${instanceId}: ${message}`);
    }
  }

  // -------------------------------------------------------------------------
  // Manifest
  // -------------------------------------------------------------------------

  manifestUrl(jobId: string): string {
    return `${this.baseUrl}/api/worker/${jobId}/manifest?token=${encodeURIComponent(
      signWorkerToken(jobId),
    )}`;
  }

  buildManifest(job: JobRow, spec: JobSpec): WorkerManifest {
    const { user_id: userId, job_id: jobId } = job;
    const ttl = this.cfg.presignTtlSeconds;

    const source =
      spec.source.kind === "url"
        ? ({ kind: "url", url: spec.source.url } as const)
        : ({
            kind: "upload",
            download_url: this.storage.presignInputDownload(userId, jobId, base(spec.source.key), ttl),
          } as const);

    // Files the steps read from `staged/`. The worker downloads them into its own
    // sandbox, so a presigned URL never lands in argv and therefore never ends up
    // in a log the user can download.
    const staged: Record<string, string> = {};
    for (const step of spec.steps) {
      if (step.op === "captions" && step.srt_key) {
        const name = base(step.srt_key);
        staged[name] = this.storage.presignInputDownload(userId, jobId, name, ttl);
      }
      // `auto.srt` is produced by the transcribe step; there is no upload for it.
    }

    const steps = planJob(spec).map(({ index, step, label }) => {
          const cmd = toCommand(step, { gpu: spec.options.gpu });
      return { index, script: cmd.script, args: cmd.args, produces: cmd.produces, label };
    });

    const uploads: WorkerManifest["uploads"] = {
      "result.mp4": {
        url: this.storage.presign("PUT", outputKey(userId, jobId, "result.mp4"), ttl),
        content_type: "video/mp4",
      },
      "worker.log": {
        url: this.storage.presign("PUT", logKey(userId, jobId, "worker.log"), ttl),
        content_type: "text/plain; charset=utf-8",
      },
    };

    return {
      job_id: jobId,
      source,
      staged,
      steps,
      uploads,
      progress_url: this.callbackUrl(jobId, "progress"),
      finish_url: this.callbackUrl(jobId, "finish"),
      artifact_url: this.callbackUrl(jobId, "artifact"),
    };
  }

  private callbackUrl(jobId: string, action: string): string {
    const token = encodeURIComponent(signWorkerToken(jobId));
    return `${this.baseUrl}/api/worker/${jobId}/${action}?token=${token}`;
  }
}

/** Storage-key basename reduced to a safe filename. */
function base(key: string): string {
  const cut = key.split("/").pop() ?? "";
  const safe = cut.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  if (safe === "") throw new RunnerError("invalid staged filename", true);
  return safe;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

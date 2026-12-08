// The runner's price-ladder semantics, exercised through a real `tick()`.
//
// The bug this file locks down: Vast answers `410 no_such_ask` for an offer
// that was rented or withdrawn between the search and the PUT. The cheapest
// rungs are the ones that churn most, so treating a dead ask as a failed
// *attempt* let three stale listings exhaust `maxAttempts` and fail a job that
// the very next price rung would have run.
//
// The assertions are therefore about counts, not messages:
//   - a dead ask must be followed by another rental inside the same attempt;
//   - any other refusal must stop at the first rung;
//   - an all-stale ladder must requeue (the next search lists different asks).
//
// A fake store is deliberate: the ladder is what is under test, and a real
// Postgres round-trip would only add ways for this to flake.

import { test } from "node:test";
import assert from "node:assert/strict";

import { JobRunner } from "../src/runner.ts";
import { VastClient } from "../src/vast.ts";
import { StorageClient } from "../src/storage.ts";
import { parseJobRequest } from "../src/steps.ts";
import type { JobStore, NewJob } from "../src/store.ts";
import type { JobEventRow, JobRow, JobSpec, JobStatus, JobView } from "../src/types.ts";

const USER = "user_alice";
const JOB = "8f14e45f-ceea-4a1f-9f6f-3c1d2b3a4c5d";

interface Call {
  method: string;
  path: string;
  body?: unknown;
}

/** One queued job, mutated in place so the assertions can read the end state. */
class FakeStore implements JobStore {
  readonly row: JobRow;
  readonly log: JobEventRow[] = [];
  readonly rejected = new Map<number, string>();
  readonly destroyed: number[] = [];
  readonly tracked: number[] = [];
  bumpCount = 0;

  constructor(specJson: string) {
    const now = new Date().toISOString();
    this.row = {
      job_id: JOB,
      user_id: USER,
      status: "queued",
      spec_json: specJson,
      vast_instance_id: null,
      offer_id: null,
      attempts: 0,
      error: null,
      manifest_json: null,
      artifact_bytes: 0,
      created_at: now,
      updated_at: now,
    };
  }

  async create(job: NewJob): Promise<JobRow> {
    void job;
    return this.row;
  }
  async getForUser(userId: string, jobId: string): Promise<JobRow | null> {
    return userId === USER && jobId === JOB ? { ...this.row } : null;
  }
  async listForUser(): Promise<JobRow[]> {
    return [this.row];
  }
  async setStatus(
    jobId: string,
    status: JobStatus,
    patch: Partial<Pick<JobRow, "vast_instance_id" | "offer_id" | "error">> = {},
  ): Promise<void> {
    assert.equal(jobId, JOB);
    this.row.status = status;
    Object.assign(this.row, patch);
  }
  async bumpAttempts(jobId: string): Promise<number> {
    assert.equal(jobId, JOB);
    this.bumpCount += 1;
    this.row.attempts += 1;
    return this.row.attempts;
  }
    /** Only the sweep touches this; a beat recorded here proves it kept firing. */
    beats = 0;
    async touch(jobId: string): Promise<void> {
      assert.equal(jobId, JOB);
      this.beats += 1;
    }
    /**
     * Mimics the SQL: only the non-queued statuses are candidates, and only when
     * their lease is older than the threshold. Exempted ids are skipped, which is
     * how a job this runner is actively driving stays untouched.
     */
    staleSweeps: Array<{ olderThanMs: number; maxAttempts: number; keep: readonly string[] }> = [];
    async markStalledIfStale(
      olderThanMs: number,
      maxAttempts: number,
      keep: readonly string[],
    ): Promise<JobRow[]> {
      this.staleSweeps.push({ olderThanMs, maxAttempts, keep });
      const sweeping = ["provisioning", "running", "uploading"].includes(this.row.status);
      const stale = Date.now() - Date.parse(this.row.updated_at) > olderThanMs;
      if (!sweeping || !stale || keep.includes(this.row.job_id)) return [];

      this.row.status = this.row.attempts >= maxAttempts ? "failed" : "queued";
      this.row.error =
        this.row.attempts >= maxAttempts
          ? "the worker stopped reporting and the attempt budget is spent"
          : "recovered after the runner stopped heartbeating; requeued";
      this.row.updated_at = new Date().toISOString();
      return [{ ...this.row }];
    }
  async liveJobs(): Promise<JobRow[]> {
    return [this.row];
  }
  async appendEvent(jobId: string, level: JobEventRow["level"], message: string): Promise<void> {
    assert.equal(jobId, JOB);
    this.log.push({
      job_id: jobId,
      seq: this.log.length + 1,
      at: new Date().toISOString(),
      level,
      message,
    });
  }
  async events(): Promise<JobEventRow[]> {
    return this.log;
  }
  async progress(): Promise<{ step_index: number; step_total: number; label: string } | null> {
    return { step_index: 0, step_total: 1, label: "trim" };
  }
  async setProgress(): Promise<void> {}
  async setManifest(jobId: string, manifestJson: string): Promise<void> {
    assert.equal(jobId, JOB);
    this.row.manifest_json = manifestJson;
  }
  async getManifest(): Promise<string | null> {
    return this.row.manifest_json;
  }
  async setArtifactBytes(jobId: string, bytes: number): Promise<void> {
    assert.equal(jobId, JOB);
    this.row.artifact_bytes = bytes;
  }
  async trackInstance(
    vastInstanceId: number,
    jobId: string,
    userId: string,
    offerId: number | null,
  ): Promise<void> {
    assert.equal(jobId, JOB);
    assert.equal(userId, USER);
    assert.equal(typeof offerId, "number");
    this.tracked.push(vastInstanceId);
  }
  async markInstanceDestroyed(vastInstanceId: number): Promise<void> {
    this.destroyed.push(vastInstanceId);
  }
  async undestroyedInstances(): Promise<
    Array<{ vast_instance_id: number; job_id: string; user_id: string; created_at: string }>
  > {
    return [];
  }
  async rejectOffer(jobId: string, offerId: number, reason: string): Promise<void> {
    assert.equal(jobId, JOB);
    this.rejected.set(offerId, reason);
  }
  async rejectedOfferIds(): Promise<number[]> {
    return [...this.rejected.keys()];
  }
  async toView(row: JobRow): Promise<JobView> {
    return {
      job_id: row.job_id,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      error: row.error,
      progress: null,
      outputs: [],
    };
  }
  async reserveUpload(): Promise<void> {}
  async isReservedUpload(): Promise<boolean> {
    return false;
  }
  async hasAnyReservation(): Promise<boolean> {
    return false;
  }
  async reservedUploadKeys(): Promise<Set<string>> {
    return new Set();
  }
  async close(): Promise<void> {}
}

const storage = new StorageClient({
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  bucket: "hookclip",
  accessKey: "AKIATEST",
  secretKey: "secret",
});

function specJson(): string {
  const spec: JobSpec = parseJobRequest(
    {
      source: { kind: "url", url: "https://example.test/clip.mp4" },
      steps: [{ op: "trim", value: { start_s: 0, end_s: 2 } }],
    },
    USER,
    JOB,
  );
  return JSON.stringify(spec);
}

interface RentReply {
  /** Ask id this reply is for; asserted so the order of the ladder is observable. */
  askId: number;
  status: number;
  json: unknown;
}

const OFFERS = [
  {
    id: 1,
    gpu_name: "GTX_1080",
    num_gpus: 1,
    dph_total: 0.042,
    reliability: 0.99,
    geolocation: "EU",
    cuda_max_good: 13.1,
    cpu_cores: 24,
    disk_space: 412,
    inet_up: 311,
    inet_down: 373,
  },
  {
    id: 2,
    gpu_name: "RTX_2060",
    num_gpus: 1,
    dph_total: 0.045,
    reliability: 0.98,
    geolocation: "EU",
    cuda_max_good: 13.1,
    cpu_cores: 16,
    disk_space: 200,
    inet_up: 400,
    inet_down: 400,
  },
];

/** Routes by path; `rentReplies` is consumed one entry per rental attempt. */
function routeTransport(rentReplies: RentReply[]) {
  const calls: Call[] = [];
  let rented: number | null = null;

  const transport = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });

    if (method === "POST" && path === "/api/v0/bundles/") {
      return { status: 200, json: { offers: OFFERS } };
    }

    const ask = /^\/api\/v0\/asks\/(\d+)\/$/.exec(path);
    if (method === "PUT" && ask) {
      const reply = rentReplies.shift();
      if (!reply) throw new Error(`unexpected extra rental for ask ${ask[1]}`);
      assert.equal(Number(ask[1]), reply.askId, "the ladder must be walked in ascending price order");
      if (reply.status >= 200 && reply.status < 300) {
        rented = (reply.json as { new_contract: number }).new_contract;
      }
      return { status: reply.status, json: reply.json };
    }

    if (rented !== null && path === `/api/v0/instances/${rented}`) {
      if (method === "GET") {
        return {
          status: 200,
          json: {
            instances: { [String(rented)]: { id: rented, actual_status: "running", gpu_name: "RTX_2060" } },
          },
        };
      }
      if (method === "DELETE") return { status: 200, json: { success: true } };
    }

    throw new Error(`unrouted request: ${method} ${path}`);
  };

  return { calls, transport };
}

async function runTick(store: FakeStore, rentReplies: RentReply[]) {
  const routed = routeTransport(rentReplies);
  const vast = new VastClient({
    apiKey: "test-key",
    maxRetries: 0,
    sleep: async () => {},
    transport: routed.transport,
  });

  // The worker reports completion itself; `awaitTerminal` only polls for it.
  // Flip to a terminal status the moment the job reaches `running`, which keeps
  // the test off the runner's real 4-second poll interval.
  const setStatus = store.setStatus.bind(store);
  store.setStatus = async (jobId, status, patch) => {
    await setStatus(jobId, status, patch);
    if (status === "running") store.row.status = "succeeded";
  };

  const runner = new JobRunner({
    store,
    vast,
    storage,
    baseUrl: "https://api.hookclip.test",
    config: { bootTimeoutMs: 1000, jobTimeoutMs: 1000, maxAttempts: 3, staleJobMs: 60_000 },
  });

  // `tick()` dispatches each job without awaiting it, so the test polls for the
    // outcome instead of assuming the promise chain has drained.
    await runner.tick();
    await until(() => store.destroyed.length > 0 || isSettled(store));
    return { calls: routed.calls };
  }

  /** Poll every few ms; `tick()` leaves the job running in the background. */
  async function until(predicate: () => boolean, ms = 5000): Promise<void> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 5));
  }
    assert.fail("the runner never settled the job");
  }

  /** Terminal, or requeued after spending an attempt. */
  function isSettled(store: FakeStore): boolean {
    const { status } = store.row;
    if (status === "succeeded" || status === "failed" || status === "cancelled") return true;
    return status === "queued" && store.bumpCount > 0;
}

test("a dead ask advances to the next rung inside the same attempt", async () => {
  const store = new FakeStore(specJson());
  const { calls } = await runTick(store, [
    { askId: 1, status: 410, json: { detail: "no_such_ask" } },
    { askId: 2, status: 200, json: { success: true, new_contract: 4242 } },
  ]);

  const puts = calls.filter((c) => c.method === "PUT" && c.path.startsWith("/api/v0/asks/"));
  assert.equal(puts.length, 2, "both rungs must be tried before the attempt is given up");
  assert.equal(puts[1].path, "/api/v0/asks/2/", "the second rung is the next-cheapest offer");
  assert.equal(store.bumpCount, 0, "an unavailable offer is not a failed attempt");
  assert.deepEqual([...store.rejected.keys()], [1], "the dead listing must be remembered");
  assert.match(store.rejected.get(1) ?? "", /ask gone \(410\)/);
  assert.equal(store.row.vast_instance_id, 4242);
  assert.equal(store.row.offer_id, 2);
  assert.equal(store.row.status, "succeeded");
  assert.deepEqual(store.tracked, [4242]);
  assert.deepEqual(store.destroyed, [4242], "the instance must be destroyed once the job ends");
});

test("a refusal that is not 'ask gone' stops at the first rung", async () => {
  const store = new FakeStore(specJson());
  const { calls } = await runTick(store, [{ askId: 1, status: 403, json: { detail: "forbidden" } }]);

  const puts = calls.filter((c) => c.method === "PUT" && c.path.startsWith("/api/v0/asks/"));
  assert.equal(puts.length, 1, "only an ask-gone status may advance the ladder");
  assert.equal(store.rejected.size, 0, "a refusal says nothing about the offer, so it stays rentable");
  assert.equal(store.bumpCount, 1, "a refusal is a real failure and does cost an attempt");
});

test("an all-stale ladder requeues instead of failing the job", async () => {
  const store = new FakeStore(specJson());
  const { calls } = await runTick(store, [
    { askId: 1, status: 410, json: { detail: "no_such_ask" } },
    { askId: 2, status: 410, json: { detail: "no_such_ask" } },
  ]);

  const puts = calls.filter((c) => c.method === "PUT" && c.path.startsWith("/api/v0/asks/"));
  assert.equal(puts.length, 2, "every rung is walked before the attempt is abandoned");
  assert.equal(store.bumpCount, 1, "two stale rungs cost exactly one attempt, not two");
  assert.equal(store.row.status, "queued", "a fresh search lists different asks, so this is retryable");
  assert.equal(store.rejected.size, 2);
  assert.ok(
    store.log.some((e) => /already taken/.test(e.message)),
    "the operator must be told the asks were gone, not that a machine failed",
  );
});

// ---------------------------------------------------------------------------
// Taking back work the previous backend abandoned
//
// The bug: `tick()` builds `busyUsers` from every live row whose status is not
// `queued`. A backend killed mid-job leaves `running` behind and nothing ever
// writes that row again -- the job is not terminal so the reaper ignores it, and
// the queue gate reads it as "this user is still busy". One crash therefore
// starves its owner's queue permanently, with a job stuck in `queued` forever.
// ---------------------------------------------------------------------------

/** A row left behind by a dead process: mid-flight and long past its lease. */
function strandedStore(status: JobStatus, attempts: number, ageMs: number): FakeStore {
  const store = new FakeStore(specJson());
  store.row.status = status;
  store.row.attempts = attempts;
  store.row.updated_at = new Date(Date.now() - ageMs).toISOString();
  return store;
}

test("a stranded job is taken back and run instead of blocking its owner", async () => {
  // Ten minutes stale against a one-minute lease: nobody is driving this row.
  const store = strandedStore("running", 1, 10 * 60_000);

  const { calls } = await runTick(store, [
    { askId: 1, status: 200, json: { success: true, new_contract: 4242 } },
  ]);

  assert.equal(store.row.status, "succeeded", "the recovered job must actually execute");
  assert.equal(store.bumpCount, 0, "recovery is not a failed attempt");
  assert.deepEqual(store.tracked, [4242], "the recovered job rents a fresh instance");
  assert.deepEqual(store.destroyed, [4242], "and destroys it");
  assert.equal(calls.length > 0, true);
  assert.ok(
    store.log.some((e) => e.level === "warn" && /stopped reporting/.test(e.message)),
    "the operator must see that the job was recovered rather than silently rerun",
  );
});

test("a stranded job with no attempts left fails instead of looping forever", async () => {
  // The budget is spent, so requeueing would restart a job that can never finish.
  const store = strandedStore("provisioning", 3, 10 * 60_000);

  const { calls } = await runTick(store, []);
  const puts = calls.filter((c) => c.method === "PUT" && c.path.startsWith("/api/v0/asks/"));

  assert.equal(puts.length, 0, "an exhausted job must not rent another GPU");
  assert.equal(store.row.status, "failed");
  assert.match(store.row.error ?? "", /attempt budget is spent/);
  assert.ok(
    store.log.some((e) => e.level === "error" && /budget is spent/.test(e.message)),
    "failing must be explained, not silent",
  );
});

test("a fresh lease is never swept, however long the worker is quiet", async () => {
  // `runJob` heartbeats for its whole life, so a genuinely slow download has a
  // fresh lease. Requeueing it would duplicate the GPU spend already in flight,
  // and `tick()` would not even re-admit it with the status it already has.
  const store = strandedStore("running", 1, 0);
  let swept = 0;
  const markStalled = store.markStalledIfStale.bind(store);
  store.markStalledIfStale = async (olderThanMs, maxAttempts, keep) => {
    const out = await markStalled(olderThanMs, maxAttempts, keep);
    swept += out.length;
    return out;
  };

  const runner = new JobRunner({
    store,
    vast: new VastClient({
      apiKey: "test-key",
      maxRetries: 0,
      sleep: async () => {},
      transport: routeTransport([]).transport,
    }),
    storage,
    baseUrl: "https://api.hookclip.test",
    config: { bootTimeoutMs: 1000, jobTimeoutMs: 1000, maxAttempts: 3, staleJobMs: 60_000 },
  });

  await runner.tick();

  assert.equal(swept, 0, "a job with a live lease must never be requeued");
  assert.equal(store.row.status, "running", "and its status must be left alone");
  assert.equal(store.bumpCount, 0);
});
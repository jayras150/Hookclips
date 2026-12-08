/**
 * HTTP-level tests: real server, real router, real Postgres, real presigning.
 * Only Clerk and S3 are replaced (dev-auth header; the storage client is real
 * because presigning is pure crypto and worth testing).
 *
 * The important assertions here are the isolation ones: Alice must never be
 * able to observe, cancel, or download Bob's job through any route.
 */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createServer, type Server } from "node:http";

import { createRouter } from "../src/api/router.ts";
import type { PostgresJobStore } from "../src/store.ts";
import { StorageClient } from "../src/storage.ts";
import { openTestStore, skipReason, type TestStore } from "./pghelper.ts";

const ALICE = "user_alice123";
const BOB = "user_bob456";

const skip = skipReason();

let db: TestStore;
let store: PostgresJobStore;
let server: Server;
let base: string;

before(async () => {
  if (skip) return; // `describe` is already skipping; nothing to set up.
  process.env.ALLOW_DEV_AUTH = "1";
  process.env.NODE_ENV = "test";

  db = await openTestStore();
  store = db.store;
  const storage = new StorageClient({
    endpoint: "https://s3.example.test",
    bucket: "hookclip",
    accessKey: "AKIATEST",
    secretKey: "secrettest",
    region: "us-east-1",
  });
  const handler = createRouter({ store, storage });
  server = createServer((req, res) => handler(req, res));

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (typeof addr === "string" || addr === null) throw new Error("no address");
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (skip) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.dispose();
  delete process.env.ALLOW_DEV_AUTH;
});

function as(userId: string): Record<string, string> {
  return { "x-dev-user-id": userId, "content-type": "application/json" };
}

async function call(
  method: string,
  path: string,
  opts: { user?: string; body?: unknown } = {},
): Promise<{ status: number; json: any; headers: Headers }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: opts.user ? as(opts.user) : { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    redirect: "manual",
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text === "" ? null : JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

const VALID_SPEC = {
  source: { kind: "url", url: "https://example.test/clip.mp4" },
  steps: [{ op: "fit", value: { aspect: "9:16", fit: "pad" } }, { op: "deliver", value: { preset: "reels" } }],
};

async function createJobFor(userId: string): Promise<string> {
  const res = await call("POST", "/api/jobs", { user: userId, body: VALID_SPEC });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.job.job_id as string;
}

describe("authentication", { skip: skip ?? false }, () => {
  it("rejects a request with no credentials", async () => {
    const res = await call("GET", "/api/jobs");
    assert.equal(res.status, 401);
  });

  it("rejects a dev header that is not a Clerk-shaped user id", async () => {
    const res = await call("GET", "/api/jobs", { user: "../../etc/passwd" });
    assert.equal(res.status, 401);
  });

  it("accepts a well-formed dev user", async () => {
    const res = await call("GET", "/api/jobs", { user: ALICE });
    assert.equal(res.status, 200);
  });
  // The header this project documents is `x-dev-user-id`; `x-dev-user` is a
  // legacy spelling. Reading only the legacy name meant the documented curl
  // in the README returned 401 on a server that looked healthy.
  it("also accepts the legacy x-dev-user spelling", async () => {
    const res = await fetch(`${base}/api/jobs`, {
      headers: { "x-dev-user": ALICE, "content-type": "application/json" },
    });
    assert.equal(res.status, 200);
  });

  it("refuses the dev header when ALLOW_DEV_AUTH is off", async () => {
    delete process.env.ALLOW_DEV_AUTH;
    try {
      const res = await call("GET", "/api/jobs", { user: ALICE });
      assert.equal(res.status, 401);
    } finally {
      process.env.ALLOW_DEV_AUTH = "1";
    }
  });
});

describe("job creation", { skip: skip ?? false }, () => {
  it("creates a job owned by the caller with a server-chosen id", async () => {
    const res = await call("POST", "/api/jobs", { user: ALICE, body: VALID_SPEC });
    assert.equal(res.status, 201);
    assert.match(res.json.job.job_id, /^[0-9a-f-]{36}$/);
    assert.equal(res.json.job.status, "queued");
  });

  it("ignores a client-supplied job_id", async () => {
    const forged = "99999999-9999-4999-8999-999999999999";
    const res = await call("POST", "/api/jobs", {
      user: ALICE,
      body: { ...VALID_SPEC, job_id: forged },
    });
    assert.equal(res.status, 201);
    assert.notEqual(res.json.job.job_id, forged, "the server must choose the id");
  });

  it("rejects an upload key belonging to another user", async () => {
    // Alice tries to point a job at Bob's object.
    const res = await call("POST", "/api/jobs", {
      user: ALICE,
      body: {
        source: { kind: "upload", key: `users/${BOB}/jobs/some-job/input/clip.mp4` },
        steps: VALID_SPEC.steps,
      },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.field, "source.key");
  });

  it("rejects an unknown step op", async () => {
    const res = await call("POST", "/api/jobs", {
      user: ALICE,
      body: { ...VALID_SPEC, steps: [{ op: "exec", value: { cmd: "rm -rf /" } }] },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.field, "steps[0].op");
  });
});

describe("cross-user isolation", { skip: skip ?? false }, () => {
  it("returns 404 (not 403) when reading another user's job", async () => {
    const aliceJob = await createJobFor(ALICE);

    const asBob = await call("GET", `/api/jobs/${aliceJob}`, { user: BOB });
    assert.equal(asBob.status, 404, "must not reveal that the job exists");

    const asAlice = await call("GET", `/api/jobs/${aliceJob}`, { user: ALICE });
    assert.equal(asAlice.status, 200);
  });

  it("lists only the caller's jobs", async () => {
    await createJobFor(ALICE);
    await createJobFor(BOB);

    const aliceList = await call("GET", "/api/jobs", { user: ALICE });
    const bobList = await call("GET", "/api/jobs", { user: BOB });

    const aliceIds = new Set(aliceList.json.jobs.map((j: any) => j.job_id));
    const bobIds = new Set(bobList.json.jobs.map((j: any) => j.job_id));

    assert.ok(aliceIds.size > 0 && bobIds.size > 0);
    for (const id of aliceIds) assert.ok(!bobIds.has(id), "a job id leaked across users");
  });

  it("refuses to cancel another user's job", async () => {
    const aliceJob = await createJobFor(ALICE);
    const res = await call("POST", `/api/jobs/${aliceJob}/cancel`, { user: BOB });
    assert.equal(res.status, 404);

    const still = await call("GET", `/api/jobs/${aliceJob}`, { user: ALICE });
    assert.equal(still.json.job.status, "queued", "Bob must not have changed Alice's job");
  });

  it("refuses to read another user's events", async () => {
    const aliceJob = await createJobFor(ALICE);
    const res = await call("GET", `/api/jobs/${aliceJob}/events`, { user: BOB });
    assert.equal(res.status, 404);
  });

  it("refuses to download another user's output", async () => {
    const aliceJob = await createJobFor(ALICE);
    const res = await call("GET", `/api/jobs/${aliceJob}/download/result.mp4`, { user: BOB });
    assert.equal(res.status, 404);
  });

  it("refuses to retry another user's job", async () => {
    const aliceJob = await createJobFor(ALICE);
    // The original is queued, so even Alice would get 409 here; the point is
    // Bob gets 404 and never learns whether the job is retryable.
    const res = await call("POST", `/api/jobs/${aliceJob}/retry`, { user: BOB });
    assert.equal(res.status, 404);
  });
});

describe("retry", { skip: skip ?? false }, () => {
  it("re-queues a failed job as a new id with the same spec", async () => {
    const original = await createJobFor(ALICE);
    await store.setStatus(original, "failed", { error: "boom: ffmpeg exit 1" });

    const res = await call("POST", `/api/jobs/${original}/retry`, { user: ALICE });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const retry = res.json.job;
    assert.notEqual(retry.job_id, original, "retry must mint a new id");
    assert.equal(retry.status, "queued", "the retry starts queued");
    assert.equal(retry.user_id, ALICE);

    // The original is left intact as history.
    const stillThere = await call("GET", `/api/jobs/${original}`, { user: ALICE });
    assert.equal(stillThere.json.job.status, "failed", "original must not be mutated");

    // The new job is independently visible to Alice.
    const fresh = await call("GET", `/api/jobs/${retry.job_id}`, { user: ALICE });
    assert.equal(fresh.json.job.status, "queued");
  });

  it("refuses to retry a job that is still queued", async () => {
    const jobId = await createJobFor(ALICE);
    const res = await call("POST", `/api/jobs/${jobId}/retry`, { user: ALICE });
    assert.equal(res.status, 409);
  });

  it("refuses to retry a succeeded job", async () => {
    const jobId = await createJobFor(ALICE);
    await store.setStatus(jobId, "succeeded");
    const res = await call("POST", `/api/jobs/${jobId}/retry`, { user: ALICE });
    assert.equal(res.status, 409);
  });
});

describe("delete", { skip: skip ?? false }, () => {
  it("deletes a succeeded job of the owner", async () => {
    const jobId = await createJobFor(ALICE);
    await store.setStatus(jobId, "succeeded");

    const res = await call("DELETE", `/api/jobs/${jobId}`, { user: ALICE });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.ok, true);

    const after = await call("GET", `/api/jobs/${jobId}`, { user: ALICE });
    assert.equal(after.status, 404, "deleted job must be gone");
  });

  it("refuses to delete another user's job", async () => {
    const aliceJob = await createJobFor(ALICE);
    await store.setStatus(aliceJob, "succeeded");

    const res = await call("DELETE", `/api/jobs/${aliceJob}`, { user: BOB });
    assert.equal(res.status, 404);

    const stillThere = await call("GET", `/api/jobs/${aliceJob}`, { user: ALICE });
    assert.equal(stillThere.status, 200, "owner's job must be untouched");
  });

  it("refuses to delete a queued job", async () => {
    const jobId = await createJobFor(ALICE);
    const res = await call("DELETE", `/api/jobs/${jobId}`, { user: ALICE });
    assert.equal(res.status, 409);
    assert.equal(res.json.error, "job_is_active");

    const stillThere = await call("GET", `/api/jobs/${jobId}`, { user: ALICE });
    assert.equal(stillThere.status, 200, "active job must still exist");
  });
});

describe("downloads", { skip: skip ?? false }, () => {
  it("redirects only for a succeeded job", async () => {
    const jobId = await createJobFor(ALICE);
    // Still queued: nothing to download yet.
    const early = await call("GET", `/api/jobs/${jobId}/download/result.mp4`, { user: ALICE });
    assert.equal(early.status, 404);

    await store.setStatus(jobId, "succeeded");
    const ready = await call("GET", `/api/jobs/${jobId}/download/result.mp4`, { user: ALICE });
    assert.equal(ready.status, 302);
    const location = ready.headers.get("location") ?? "";
    // The redirect must be a signed URL inside this job's own prefix.
    assert.ok(location.includes("X-Amz-Signature="), "must be presigned");
    assert.ok(location.includes(`users/${ALICE}/jobs/${jobId}/out/result.mp4`));
    assert.ok(!location.includes(BOB));
  });

  it("cannot escape the job prefix with a traversal name", async () => {
    const jobId = await createJobFor(ALICE);
    await store.setStatus(jobId, "succeeded");
    const res = await call("GET", `/api/jobs/${jobId}/download/..%2F..%2Fsecret.mp4`, {
      user: ALICE,
    });
    const location = res.headers.get("location") ?? "";
    // Whatever happens, the signed key must still be inside this job's out/.
    if (res.status === 302) {
      assert.ok(location.includes(`jobs/${jobId}/out/`), `escaped prefix: ${location}`);
      assert.ok(!location.includes(".."), `traversal in key: ${location}`);
    } else {
      assert.equal(res.status, 400);
    }
  });
});

describe("upload presign", { skip: skip ?? false }, () => {
  it("derives the key from the verified user, not the request", async () => {
    const res = await call("POST", "/api/uploads/presign", {
      user: ALICE,
      body: { filename: "holiday.mp4", bytes: 1024, content_type: "video/mp4" },
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.key.startsWith(`users/${ALICE}/jobs/${res.json.job_id}/input/`));
    assert.ok(res.json.upload_url.includes("X-Amz-Signature="));
  });

  it("sanitises a hostile filename", async () => {
    const res = await call("POST", "/api/uploads/presign", {
      user: ALICE,
      body: { filename: "../../../etc/passwd", bytes: 10 },
    });
    assert.equal(res.status, 200);
    assert.ok(!res.json.key.includes(".."), res.json.key);
    assert.ok(res.json.key.startsWith(`users/${ALICE}/`));
  });

  it("rejects a zero-byte upload", async () => {
    const res = await call("POST", "/api/uploads/presign", {
      user: ALICE,
      body: { filename: "a.mp4", bytes: 0 },
    });
    assert.equal(res.status, 400);
  });

    it("presigns a sidecar in the same job prefix", async () => {
      const res = await call("POST", "/api/uploads/presign", {
        user: ALICE,
        body: {
          filename: "clip.mp4",
          bytes: 2048,
          content_type: "video/mp4",
          sidecars: [{ filename: "subs.srt", bytes: 64, content_type: "text/plain" }],
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.uploads.length, 2);
      assert.deepEqual(
        res.json.uploads.map((u: any) => u.name),
        ["clip.mp4", "subs.srt"],
      );
      const prefix = `users/${ALICE}/jobs/${res.json.job_id}/input/`;
      for (const upload of res.json.uploads) {
        assert.ok(upload.key.startsWith(prefix), upload.key);
      }
    });

    it("refuses a sidecar whose name collides with the primary file", async () => {
      const res = await call("POST", "/api/uploads/presign", {
        user: ALICE,
        body: { filename: "clip.mp4", bytes: 10, sidecars: [{ filename: "clip.mp4", bytes: 10 }] },
      });
      assert.equal(res.status, 400);
    });
  });

  describe("upload reservations", { skip: skip ?? false }, () => {
    /** Presign a file, then create a job that reuses the reserved id. */
    async function presignAndCreate(userId: string, steps = VALID_SPEC.steps) {
      const presign = await call("POST", "/api/uploads/presign", {
        user: userId,
        body: { filename: "clip.mp4", bytes: 4096, content_type: "video/mp4" },
      });
      assert.equal(presign.status, 200);
      return call("POST", "/api/jobs", {
        user: userId,
        body: {
          job_id: presign.json.job_id,
          source: { kind: "upload", key: presign.json.key },
          steps,
        },
      });
    }

    it("accepts the job id it presigned an upload under", async () => {
      const res = await presignAndCreate(ALICE);
      assert.equal(res.status, 201, JSON.stringify(res.json));
      assert.match(res.json.job.job_id, /^[0-9a-f-]{36}$/);
    });

    it("rejects a key that was never presigned, even inside the right prefix", async () => {
      const presign = await call("POST", "/api/uploads/presign", {
        user: ALICE,
        body: { filename: "clip.mp4", bytes: 4096 },
      });
      const jobId = presign.json.job_id as string;

      // Guessing a different filename inside one's own prefix must not work:
      // otherwise any object an attacker can guess or discover becomes readable.
      const res = await call("POST", "/api/jobs", {
        user: ALICE,
        body: {
          job_id: jobId,
          source: { kind: "upload", key: `users/${ALICE}/jobs/${jobId}/input/guessed.mp4` },
          steps: VALID_SPEC.steps,
        },
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.field, "source.key");
    });

    it("ignores a job id reserved by another user", async () => {
      const presign = await call("POST", "/api/uploads/presign", {
        user: BOB,
        body: { filename: "bob.mp4", bytes: 4096 },
      });
      const bobJobId = presign.json.job_id as string;

      // Bob holds the reservation, so Alice reusing his id gets a fresh one.
      const res = await call("POST", "/api/jobs", {
        user: ALICE,
        body: { job_id: bobJobId, source: VALID_SPEC.source, steps: VALID_SPEC.steps },
      });
      assert.equal(res.status, 201);
      assert.notEqual(res.json.job.job_id, bobJobId);
    });

    it("rejects an srt key that was not presigned as a sidecar", async () => {
      const presign = await call("POST", "/api/uploads/presign", {
        user: ALICE,
        body: { filename: "clip.mp4", bytes: 4096 },
      });
      const jobId = presign.json.job_id as string;

      const res = await call("POST", "/api/jobs", {
        user: ALICE,
        body: {
          job_id: jobId,
          source: { kind: "upload", key: presign.json.key },
          steps: [
            { op: "captions", value: { preset: "clean", srt_key: `users/${ALICE}/jobs/${jobId}/input/subs.srt` } },
            { op: "deliver", value: { preset: "reels" } },
          ],
        },
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.field, "steps[0].srt_key");
    });

    it("accepts an srt key that was presigned as a sidecar", async () => {
      const presign = await call("POST", "/api/uploads/presign", {
        user: ALICE,
        body: { filename: "clip.mp4", bytes: 4096, sidecars: [{ filename: "subs.srt", bytes: 64 }] },
      });
      const jobId = presign.json.job_id as string;
      const videoItem = presign.json.uploads.find((u: any) => u.name === "clip.mp4");
      const srtItem = presign.json.uploads.find((u: any) => u.name === "subs.srt");

      const res = await call("POST", "/api/jobs", {
        user: ALICE,
        body: {
          job_id: jobId,
          source: { kind: "upload", key: videoItem.key },
          steps: [
            { op: "captions", value: { preset: "clean", srt_key: srtItem.key } },
            { op: "deliver", value: { preset: "reels" } },
          ],
        },
      });
      assert.equal(res.status, 201, JSON.stringify(res.json));
    });
});

describe("worker callbacks", { skip: skip ?? false }, () => {
  it("rejects a callback with no token", async () => {
    const jobId = await createJobFor(ALICE);
    const res = await call("GET", `/api/worker/${jobId}/manifest`);
    assert.equal(res.status, 401);
  });

  it("rejects a token minted for a different job", async () => {
    const jobId = await createJobFor(ALICE);
    const otherJob = await createJobFor(ALICE);
    const { signWorkerToken } = await import("../src/callback.ts");
    const token = encodeURIComponent(signWorkerToken(otherJob));

    const res = await call("GET", `/api/worker/${jobId}/manifest?token=${token}`);
    assert.equal(res.status, 401, "a token must only address its own job");
  });

  it("serves the manifest to a correctly scoped token", async () => {
    const jobId = await createJobFor(ALICE);
    const { signWorkerToken } = await import("../src/callback.ts");
    const token = encodeURIComponent(signWorkerToken(jobId));

    // No manifest exists until the runner composes one.
    const before = await call("GET", `/api/worker/${jobId}/manifest?token=${token}`);
    assert.equal(before.status, 404);

    await store.setManifest(jobId, JSON.stringify({ job_id: jobId, steps: [] }));
    const after = await call("GET", `/api/worker/${jobId}/manifest?token=${token}`);
    assert.equal(after.status, 200);
    assert.equal(after.json.job_id, jobId);
  });

  it("lets the worker report progress but not success", async () => {
    const jobId = await createJobFor(ALICE);
    const { signWorkerToken } = await import("../src/callback.ts");
    const token = encodeURIComponent(signWorkerToken(jobId));

    const progress = await call("POST", `/api/worker/${jobId}/progress?token=${token}`, {
      body: { step_index: 1, step_total: 4, label: "reframing" },
    });
    assert.equal(progress.status, 204);
    assert.equal((await store.progress(jobId))?.label, "reframing");

    // A worker cannot set an arbitrary status: only succeeded/failed exist, and
    // it must name one of them explicitly.
    const bogus = await call("POST", `/api/worker/${jobId}/finish?token=${token}`, {
      body: { status: "paid" },
    });
    assert.equal(bogus.status, 204);
    const row = await store.getForUser(ALICE, jobId);
    assert.equal(row?.status, "failed", "an unrecognised status must not succeed the job");
  });

  it("records the artifact byte count", async () => {
    const jobId = await createJobFor(ALICE);
    const { signWorkerToken } = await import("../src/callback.ts");
    const token = encodeURIComponent(signWorkerToken(jobId));

    const res = await call("POST", `/api/worker/${jobId}/artifact?token=${token}`, {
      body: { name: "result.mp4", bytes: 5_242_880 },
    });
    assert.equal(res.status, 204);
    assert.equal((await store.getForUser(ALICE, jobId))?.artifact_bytes, 5_242_880);
  });

  it("serves a bootstrap script that is inert shell", async () => {
    const jobId = await createJobFor(ALICE);
    const { signWorkerToken } = await import("../src/callback.ts");
    const token = encodeURIComponent(signWorkerToken(jobId));

    const res = await fetch(`${base}/api/worker/${jobId}/bootstrap?token=${token}`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(body.startsWith("#!/usr/bin/env bash"));
    assert.ok(body.includes("run_job.py"));
    // The manifest URL must carry its own token; the bootstrap URL's token is
    // not reused verbatim for a different route.
    assert.ok(body.includes("/manifest"));
        // The bootstrap must provision what a plain base image lacks, because the
        // worker image is not assumed to be pre-baked or privately hosted.
        assert.ok(body.includes("apt-get"));
        assert.ok(body.includes("/runner"));
            // Live regression: a plain Ubuntu CUDA image already ships ffmpeg 4.4, so a
            // bare presence guard skipped the upgrade and ffmpeg-skill 3.x refused the
            // very first step ("FFmpeg 6.1 or later"). The bootstrap must judge the
            // version, install a newer build over it, and make it win on PATH.
            assert.ok(!/if ! command -v ffmpeg/.test(body), "presence is not a version check");
            assert.ok(body.includes("ffmpeg_major"), "the bootstrap must read the ffmpeg version");
            assert.ok(/\[ "\$\(ffmpeg_major\)" -lt 6 \]/.test(body), "the gate must be a major-version floor");
            assert.ok(body.includes("export PATH=\"/opt/ffmpeg/bin:$PATH\""), "the new build must lead PATH");
            // The download must name a real asset; a 404 here would only surface on the
            // GPU, after the instance is already paid for.
            assert.match(body, /ffmpeg-n\$\{ver\}-latest-\$\{fa\}-gpl-\$\{ver\}\.tar\.xz/);
      });

          it("rebuilds worker URLs from PUBLIC_BASE_URL, never from the request host", async () => {
            // Live regression: the bootstrap was served with manifest/runner URLs
            // derived from `req.url`, which is parsed against a placeholder origin.
            // The GPU instance therefore curled `http://localhost/...`, hit its own
            // port 80 and died with `curl: (7) Connection refused` before any step
            // ran — invisibly, because the log only existed on the instance.
            const jobId = await createJobFor(ALICE);
            const { signWorkerToken } = await import("../src/callback.ts");
            const token = encodeURIComponent(signWorkerToken(jobId));

            const previous = process.env.PUBLIC_BASE_URL;
            process.env.PUBLIC_BASE_URL = "https://tunnel.example.test/";
            try {
              const res = await fetch(`${base}/api/worker/${jobId}/bootstrap?token=${token}`);
              assert.equal(res.status, 200);
              const body = await res.text();

              assert.ok(
                body.includes("https://tunnel.example.test/api/worker/"),
                "worker URLs must be absolute on the public base",
              );
              assert.ok(!body.includes("http://localhost"), "must never emit a request-derived origin");
              assert.ok(!body.includes("127.0.0.1:8787"), "must never emit the listen address");
              // The trailing slash on the configured base must not double up.
              assert.ok(!body.includes("tunnel.example.test//api"));

              // Live regression: `/\/bootstrap.*$/` also swallowed the query, so the
              // worker fetched the manifest and runner with no token and died on
              // `curl: (22) ... 401` before running a single step. Both derived URLs
              // must keep the credential.
              for (const name of ["manifest.json", "run_job.py"]) {
                const line = body.split("\n").find((l) => l.includes(name)) ?? "";
                const url = line.split("'")[1] ?? "";
                assert.ok(url.startsWith("https://tunnel.example.test/api/worker/"), `bad url for ${name}: ${url}`);
                assert.match(url, /\/manifest\?token=|\/runner\?token=/, `${name} lost its token: ${url}`);
                assert.ok(!url.includes("/bootstrap"), `${name} still points at the bootstrap route: ${url}`);
              }
            } finally {
              if (previous === undefined) delete process.env.PUBLIC_BASE_URL;
              else process.env.PUBLIC_BASE_URL = previous;
            }
          });

          it("fails loudly when PUBLIC_BASE_URL is not configured", async () => {
            const jobId = await createJobFor(ALICE);
            const { signWorkerToken } = await import("../src/callback.ts");
            const token = encodeURIComponent(signWorkerToken(jobId));

            const previous = process.env.PUBLIC_BASE_URL;
            delete process.env.PUBLIC_BASE_URL;
            try {
              const res = await fetch(`${base}/api/worker/${jobId}/bootstrap?token=${token}`);
              // Serving a script full of `http://localhost` would be a silent
              // misconfiguration that only surfaces as a stalled, billing instance.
              assert.equal(res.status, 500);
            } finally {
              if (previous !== undefined) process.env.PUBLIC_BASE_URL = previous;
            }
          });

      it("serves the runner as a job-scoped python file", async () => {
        const jobId = await createJobFor(ALICE);
        const { signWorkerToken } = await import("../src/callback.ts");
        const token = encodeURIComponent(signWorkerToken(jobId));

        const res = await fetch(`${base}/api/worker/${jobId}/runner?token=${token}`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get("content-type") ?? "", /text\/x-python/);
        assert.match(res.headers.get("cache-control") ?? "", /no-store/);
        const body = await res.text();
        assert.ok(body.includes("HOOKCLIP_JOB_ID"));
        assert.ok(body.includes("HOOKCLIP_MANIFEST_URL"));
      });

      it("rejects the runner without a job-scoped token", async () => {
        const jobId = await createJobFor(ALICE);
        const res = await fetch(`${base}/api/worker/${jobId}/runner`);
        assert.equal(res.status, 401);
  });
});

describe("static UI", { skip: skip ?? false }, () => {
  it("serves the index at the root", async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const body = await res.text();
    // The UI must offer select-based choices, never a raw command box.
    assert.ok(body.includes("<select"));
    assert.ok(!body.includes("<textarea"), "no free-text FFmpeg syntax field");
  });

  it("serves the app script and stylesheet with the right MIME types", async () => {
    const js = await fetch(`${base}/web/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /text\/javascript/);

    const css = await fetch(`${base}/web/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
  });

  it("refuses any asset outside the allow-list", async () => {
    for (const path of ["/web/server.ts", "/web/../src/main.ts", "/web/%2e%2e/%2e%2e/package.json"]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 404, path);
    }
  });

  it("sends a framing-denying CSP on the index", async () => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("base-uri 'none'"));
    assert.equal(res.headers.get("x-frame-options"), "DENY");
  });

  it("substitutes the Clerk CDN origin and publishable key into the page", async () => {
    // index.html ships placeholders; the server is the only part that knows the
    // configuration. A page still containing `[CLERK_CDN_URL]` would request a
    // script from a host that cannot exist.
    const previous = { cdn: process.env.CLERK_CDN_URL, pk: process.env.CLERK_PUBLISHABLE_KEY };
    process.env.CLERK_CDN_URL = "https://clerk.example.test";
    process.env.CLERK_PUBLISHABLE_KEY = "pk_test_ZXhhbXBsZQ==";
    try {
      const res = await fetch(`${base}/`);
      const html = await res.text();
      assert.ok(!html.includes("[CLERK_CDN_URL]"), "CDN placeholder survived substitution");
      assert.ok(!html.includes("[CLERK_PUBLISHABLE_KEY]"), "publishable placeholder survived");
      assert.ok(html.includes("https://clerk.example.test/npm/@clerk/clerk-js@6/dist/clerk.browser.js"));
      assert.ok(html.includes("https://clerk.example.test/npm/@clerk/ui@1/dist/ui.browser.js"));
      assert.ok(html.includes('data-clerk-publishable-key="pk_test_ZXhhbXBsZQ=="'));

      // A custom CDN must also be permitted by the CSP, or the browser blocks the
      // very script the page just requested.
      const csp = res.headers.get("content-security-policy") ?? "";
      assert.ok(csp.includes("https://clerk.example.test"), "custom CDN missing from script-src");
      assert.ok(!csp.includes("clerk.browser.js"), "CSP must name origins, not script paths");
    } finally {
      if (previous.cdn === undefined) delete process.env.CLERK_CDN_URL;
      else process.env.CLERK_CDN_URL = previous.cdn;
      if (previous.pk === undefined) delete process.env.CLERK_PUBLISHABLE_KEY;
      else process.env.CLERK_PUBLISHABLE_KEY = previous.pk;
    }
  });

  it("never trusts a plain-HTTP CDN origin", async () => {
    const previous = process.env.CLERK_CDN_URL;
    process.env.CLERK_CDN_URL = "http://insecure.example.test";
    try {
      const res = await fetch(`${base}/`);
      const csp = res.headers.get("content-security-policy") ?? "";
      assert.ok(!csp.includes("insecure.example.test"), "http: origin must not reach the CSP");
    } finally {
      if (previous === undefined) delete process.env.CLERK_CDN_URL;
      else process.env.CLERK_CDN_URL = previous;
    }
  });

  /**
   * A `<select>` that no code reads is a lie: the user picks an option and the
   * job silently ignores it. Every option-bearing select in the markup must be
   * referenced by `buildSteps()`/the request body in app.js.
   */
  it("wires every editing select into the request body", async () => {
    const html = await (await fetch(`${base}/`)).text();
    const js = await (await fetch(`${base}/web/app.js`)).text();

    const ids = [...html.matchAll(/<select id="([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(ids.length >= 10, `expected the full editing form, saw ${ids.length}`);

    // `source-kind` selects the source mode and is read directly; the rest must
    // appear as a `$("...")` binding in app.js.
    for (const id of ids) {
      if (id === "source-kind") continue;
      assert.ok(
        js.includes(`$("${id}")`),
        `<select id="${id}"> is never read by app.js (decorative control)`,
      );
    }
  });
});

describe("error handling", { skip: skip ?? false }, () => {
  it("rejects malformed JSON with 400", async () => {
    const res = await fetch(`${base}/api/jobs`, {
      method: "POST",
      headers: as(ALICE),
      body: "{not json",
    });
    assert.equal(res.status, 400);
  });

  it("returns 404 for an unknown route", async () => {
    const res = await call("GET", "/api/nope", { user: ALICE });
    assert.equal(res.status, 404);
  });
  // A leftover `[S3_ENDPOINT]` placeholder used to surface as a bare
  // `internal_error` from inside the signer, pointing nowhere. It is a
  // deployment mistake, so it must name the setting and stay a 5xx.
  it("names the missing S3 setting instead of returning a bare internal_error", async () => {
    const unconfigured = createRouter({
      store,
      storage: new StorageClient({
        endpoint: "[S3_ENDPOINT]",
        bucket: "[S3_BUCKET]",
        accessKey: "[S3_ACCESS_KEY]",
        secretKey: "[S3_SECRET_KEY]",
      }),
    });
    const server = createServer((req, res) => unconfigured(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    if (typeof addr === "string" || addr === null) throw new Error("no address");
    const port = addr.port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/uploads/presign`, {
        method: "POST",
        headers: { ...as(ALICE), "content-type": "application/json" },
        body: JSON.stringify({ filename: "clip.mp4", content_type: "video/mp4", bytes: 1024 }),
      });
      const body = (await res.json()) as { error: string; message: string };
      assert.equal(res.status, 500);
      assert.match(body.message, /S3_ENDPOINT/);
      assert.notEqual(body.error, "internal_error");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});


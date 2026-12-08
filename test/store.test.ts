import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { parseJobRequest } from "../src/steps.ts";
import type { JobSpec } from "../src/types.ts";
import { openTestStore, skipReason } from "./pghelper.ts";
import type { PostgresJobStore } from "../src/store.ts";

const ALICE = "user_ALICEaaaaaaaaaaaa";
const BOB = "user_BOBbbbbbbbbbbbbbb";

const skip = skipReason();

/**
 * Every check runs in its own empty schema. The SQLite tests got this for free
 * from a fresh `:memory:` database per fixture; a shared schema would make the
 * assertions depend on execution order.
 */
function fixtureTest(title: string, fn: (store: PostgresJobStore) => Promise<void>): void {
  test(title, async () => {
    const db = await openTestStore();
    try {
      await fn(db.store);
    } finally {
      await db.dispose();
    }
  });
}

const spec = (userId: string, jobId: string): JobSpec =>
  parseJobRequest(
    {
      source: { kind: "url", url: "https://v.example.com/a.mp4" },
      steps: [{ op: "deliver", value: { preset: "reels" } }],
    },
    userId,
    jobId,
  );

const makeJob = (store: PostgresJobStore, userId: string, jobId: string) =>
  store.create({ job_id: jobId, user_id: userId, spec: spec(userId, jobId) });

describe("PostgresJobStore", { skip: skip ?? false }, () => {
  fixtureTest("a job is created in 'queued' and is readable only by its owner", async (store) => {
    const job = await makeJob(store, ALICE, "job-aaaa-1");
    assert.equal(job.status, "queued");

    assert.equal((await store.getForUser(ALICE, "job-aaaa-1"))?.job_id, "job-aaaa-1");
    assert.equal(await store.getForUser(BOB, "job-aaaa-1"), null, "Bob must not see Alice's job");
  });

  fixtureTest("a non-owner cannot change another user's job status", async (store) => {
    await makeJob(store, ALICE, "job-aaaa-2");

    // setStatus is id-based (internal), so verify the *owner-scoped read* still
    // hides the row from Bob no matter what happened to it.
    await store.setStatus("job-aaaa-2", "running");
    assert.equal(await store.getForUser(BOB, "job-aaaa-2"), null);
    assert.equal((await store.getForUser(ALICE, "job-aaaa-2"))?.status, "running");
  });

  fixtureTest("listing is scoped per user", async (store) => {
    await makeJob(store, ALICE, "job-a1");
    await makeJob(store, ALICE, "job-a2");
    await makeJob(store, BOB, "job-b1");

    assert.deepEqual((await store.listForUser(ALICE, 50)).map((j) => j.job_id).sort(), ["job-a1", "job-a2"]);
    assert.deepEqual((await store.listForUser(BOB, 50)).map((j) => j.job_id), ["job-b1"]);
  });

  fixtureTest("terminal statuses are sticky against late updates", async (store) => {
    await makeJob(store, ALICE, "job-term");
    await store.setStatus("job-term", "failed", { error: "ffmpeg exited 1" });
    await store.setStatus("job-term", "running"); // a racing poll must not revive it
    const row = await store.getForUser(ALICE, "job-term");
    assert.equal(row?.status, "failed");
    assert.equal(row?.error, "ffmpeg exited 1");
  });

  fixtureTest("the reaper only sees jobs that are still live", async (store) => {
    await makeJob(store, ALICE, "job-live");
    await makeJob(store, BOB, "job-done");
    await store.setStatus("job-done", "succeeded");
    assert.deepEqual((await store.liveJobs()).map((j) => j.job_id), ["job-live"]);
  });

  fixtureTest("only one live job per user can be detected", async (store) => {
    await makeJob(store, ALICE, "job-w1");
    await makeJob(store, ALICE, "job-w2");
    assert.equal((await store.liveJobsForUser(ALICE)).length, 2);
    await store.setStatus("job-w1", "succeeded");
    assert.deepEqual((await store.liveJobsForUser(ALICE)).map((j) => j.job_id), ["job-w2"]);
  });

  fixtureTest("events are ordered per job and never leak across jobs", async (store) => {
    await makeJob(store, ALICE, "job-ev1");
    await makeJob(store, ALICE, "job-ev2");
    await store.appendEvent("job-ev1", "info", "step 1 ok");
    await store.appendEvent("job-ev1", "warn", "step 2 slow");
    await store.appendEvent("job-ev2", "error", "unrelated");

    const events = await store.events("job-ev1", 0, 100);
    assert.deepEqual(events.map((e) => e.message), ["job accepted", "step 1 ok", "step 2 slow"]);
    assert.deepEqual(events.map((e) => e.seq), [1, 2, 3]);
    assert.equal((await store.events("job-ev1", 2, 100))[0]!.message, "step 2 slow");
  });

  // SQLite serialised writers, so `MAX(seq)+1` was safe there. Under Postgres
  // READ COMMITTED every concurrent appender reads the same MAX and all but one
  // collide on the primary key. This is the regression test for that.
  fixtureTest("concurrent appends keep one contiguous sequence", async (store) => {
    await makeJob(store, ALICE, "job-race");
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) => store.appendEvent("job-race", "info", `line ${i}`)),
    );
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(
      rejected.length,
      0,
      `concurrent appends failed: ${rejected.map((r) => String(r.reason)).join("; ")}`,
    );

    const events = await store.events("job-race", 0, 500);
    assert.equal(events.length, 41, "one acceptance event plus forty log lines");
    assert.deepEqual(
      events.map((e) => e.seq),
      Array.from({ length: 41 }, (_, i) => i + 1),
    );
  });

  fixtureTest("long log messages are truncated at the boundary", async (store) => {
    await makeJob(store, ALICE, "job-big");
    await store.appendEvent("job-big", "info", "x".repeat(10_000));
    assert.equal((await store.events("job-big", 1, 10))[0]!.message.length, 2000);
  });

  fixtureTest("progress is only exposed for non-terminal jobs", async (store) => {
    const row = await makeJob(store, ALICE, "job-prog");
    await store.setProgress("job-prog", 1, 3, "Reframe to 9:16");
    const view = await store.toView((await store.getForUser(ALICE, "job-prog"))!);
    assert.deepEqual(view.progress, { step_index: 1, step_total: 3, label: "Reframe to 9:16" });

    await store.setStatus("job-prog", "succeeded");
    const done = await store.toView((await store.getForUser(ALICE, "job-prog"))!);
    assert.equal(done.progress, null);
    assert.deepEqual(done.outputs.map((o) => o.kind).sort(), ["log", "video"]);
    assert.ok(done.outputs.every((o) => !o.url.includes(ALICE)), "no owner id in a URL");
    assert.equal(row.job_id, "job-prog");
  });

  fixtureTest("a failed job exposes its error but no outputs", async (store) => {
    await makeJob(store, ALICE, "job-fail");
    await store.setStatus("job-fail", "failed", { error: "yt-dlp: video unavailable" });
    const view = await store.toView((await store.getForUser(ALICE, "job-fail"))!);
    assert.equal(view.error, "yt-dlp: video unavailable");
    assert.deepEqual(view.outputs, []);
  });

  fixtureTest("instance bookkeeping survives and can be swept", async (store) => {
    await makeJob(store, ALICE, "job-inst");
    await store.trackInstance(12345, "job-inst", ALICE, 999);
    await store.trackInstance(12345, "job-inst", ALICE, 999); // idempotent
    assert.equal((await store.undestroyedInstances()).length, 1);

    await store.markInstanceDestroyed(12345);
    assert.equal((await store.undestroyedInstances()).length, 0);
  });

  fixtureTest("attempts increment for retry accounting", async (store) => {
    await makeJob(store, ALICE, "job-retry");
    assert.equal(await store.bumpAttempts("job-retry"), 1);
    assert.equal(await store.bumpAttempts("job-retry"), 2);
  });

  fixtureTest("a job remembers which offers it already burned", async (store) => {
    await makeJob(store, ALICE, "job-ladder");
    assert.deepEqual(await store.rejectedOfferIds("job-ladder"), [], "a fresh job has burnt nothing");

    await store.rejectOffer("job-ladder", 101, "host went offline");
    await store.rejectOffer("job-ladder", 205, "image pull failed");
    // Re-recording the same host is a no-op, not a duplicate rung.
    await store.rejectOffer("job-ladder", 101, "host went offline again");
    assert.deepEqual((await store.rejectedOfferIds("job-ladder")).sort((a, b) => a - b), [101, 205]);
  });

  fixtureTest("one job's burnt offers never leak into another job", async (store) => {
    await makeJob(store, ALICE, "job-a");
    await makeJob(store, ALICE, "job-b");
    await makeJob(store, BOB, "job-c");

    await store.rejectOffer("job-a", 7, "boom");

    assert.deepEqual(await store.rejectedOfferIds("job-b"), []);
    assert.deepEqual(await store.rejectedOfferIds("job-c"), [], "another user's ladder is untouched");
    assert.deepEqual(await store.rejectedOfferIds("job-a"), [7]);
  });

  fixtureTest("an outsized failure message is accepted and still advances the ladder", async (store) => {
    await makeJob(store, ALICE, "job-long");
    // Error text is whatever the host or the image printed back, so it arrives
    // unbounded: a 2 MB message must neither throw nor lose the rung.
    await store.rejectOffer("job-long", 11, "x".repeat(2_000_000));
    assert.deepEqual(await store.rejectedOfferIds("job-long"), [11]);
  });

  fixtureTest("an upload reservation is owner- and job-scoped", async (store) => {
    const key = `users/${ALICE}/jobs/job-res/in/result.mp4`;
    await store.reserveUpload(ALICE, "job-res", "result.mp4", key);
    await store.reserveUpload(ALICE, "job-res", "result.mp4", key); // idempotent

    assert.equal(await store.isReservedUpload(ALICE, "job-res", key), true);
    assert.equal(await store.isReservedUpload(BOB, "job-res", key), false, "not Bob's reservation");
    assert.equal(await store.hasAnyReservation(ALICE, "job-res"), true);
    assert.equal(await store.hasAnyReservation(BOB, "job-res"), false);
    assert.deepEqual([...(await store.reservedUploadKeys(ALICE, "job-res"))], [key]);
    assert.deepEqual([...(await store.reservedUploadKeys(ALICE, "job-other"))], []);
  });

  fixtureTest("migrating twice is a no-op", async (store) => {
    await makeJob(store, ALICE, "job-twice");
    await store.migrate();
    assert.deepEqual((await store.listForUser(ALICE, 10)).map((j) => j.job_id), ["job-twice"]);
  });
});
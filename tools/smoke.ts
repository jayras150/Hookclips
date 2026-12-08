/**
 * Smoke test for the modules that cannot be unit-tested without cloud
 * credentials: real imports, real synthetic data, no network.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";

// --- vast.ts -------------------------------------------------------------
const { VastClient, buildOnstart, shellQuote, DEAD_STATUSES } = await import("../src/vast.ts");
const { JobRunner, DEFAULT_RUNNER_CONFIG } = await import("../src/runner.ts");
const { StorageClient } = await import("../src/storage.ts");
const { signWorkerToken, verifyWorkerToken } = await import("../src/callback.ts");
const { PostgresJobStore, testDatabaseUrl, quoteIdent } = await import("../src/store.ts");
const { parseJobRequest } = await import("../src/steps.ts");

// shellQuote must neutralise every metacharacter a user could type. Verified
// against a real POSIX shell: the quoted value must come back byte-identical
// from exactly one argument, no matter what is inside it.
const { spawnSync } = await import("node:child_process");
const hostileInputs = [
  "x; rm -rf /",
  "$(curl evil.test)",
  "`id`",
  "a && b || c",
  "x' ; wget y ; '",
  "\n; reboot\n",
  "*",
  "it's",
  "a b",
  'quote"inside',
  "back\\slash",
  "tab\there",
  ";|&<>()$`",
];

// One bash invocation for all inputs. The script text is piped over stdin
// (`bash -s`) because this is exactly how buildOnstart uses shellQuote:
// interpolated into a script body. Each quoted value is echoed NUL-separated.
const script =
  hostileInputs.map((s) => `printf '%s\\0' ${shellQuote(s)}`).join("\n") + "\n";
const proc = spawnSync("bash", ["-s"], { input: script, encoding: "utf8" });
assert.equal(proc.status, 0, proc.stderr);
const roundTripped = proc.stdout.split("\0").slice(0, -1);
assert.deepEqual(roundTripped, hostileInputs, "shellQuote must round-trip through bash intact");
console.log("shellQuote verified against real bash:", hostileInputs.length, "hostile inputs");

// onstart must fit Vast's 4048-character cap even with a long URL.
const onstart = buildOnstart({
  scriptUrl: "https://example.test" + "/api/worker/" + "x".repeat(36) + "/bootstrap?token=y",
  jobId: "0f0f0f0f-0000-4000-8000-000000000000",
});
assert.ok(onstart.length <= 4048, `onstart is ${onstart.length} chars`);
console.log("vast.buildOnstart ok:", onstart.length, "chars");

// A transport that answers from a script lets the whole client be exercised
// without an API key. Matches the real `Transport` seam: (method, path, body).
type Call = { method: string; path: string; body: unknown };
function fakeTransport(responses: Array<{ status: number; json: unknown }>) {
  const calls: Call[] = [];
  return {
    calls,
    transport: async (method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected request: ${method} ${path}`);
      return { status: next.status, json: next.json };
    },
  };
}

// create -> reads `new_contract` (the real Vast field name, not `id`).
const offer = { id: 101, gpu_name: "RTX_4090", dph_total: 0.42, reliability: 0.99 };
const t1 = fakeTransport([
  { status: 200, json: { offers: [offer] } },
  { status: 200, json: { success: true, new_contract: 777 } },
  { status: 200, json: { instances: { "777": { id: 777, actual_status: "running", gpu_name: "RTX_4090" } } } },
  { status: 200, json: { success: true } },
]);
const vast = new VastClient({ apiKey: "test-key", transport: t1.transport });

const found = await vast.searchOffers({ gpuNames: ["RTX_4090"], maxPricePerHour: 1, limit: 5 });
assert.equal(found[0]?.id, 101);

const id = await vast.createInstance({
  offer_id: 101,
  image: "[WORKER_IMAGE]",
  label: "hookclip job:abc",
  disk_gb: 40,
  onstart: "echo hi",
  env: { HOOKCLIP_JOB_ID: "abc" },
  price_per_hour: 0.5,
});
assert.equal(id, 777, "createInstance must read new_contract");

const info = await vast.waitUntilRunning(777, { timeoutMs: 5000, pollMs: 10 });
assert.equal(info.gpu_name, "RTX_4090");

const destroyed = await vast.destroyInstance(777);
assert.equal(destroyed.alreadyGone, false);
console.log("vast CRUD ok:", t1.calls.map((c) => `${c.method} ${c.path}`).join(" | "));

// A dead status must be reported as dead (never spun on until timeout).
assert.ok(DEAD_STATUSES.has("exited") && DEAD_STATUSES.has("unknown") && DEAD_STATUSES.has("offline"));

// 404 on destroy is "already gone", not an error: the job must still finish.
const t2 = fakeTransport([{ status: 404, json: { detail: "not found" } }]);
const vast2 = new VastClient({ apiKey: "test-key", transport: t2.transport });
assert.equal((await vast2.destroyInstance(1)).alreadyGone, true);

// 429 must be retried, not surfaced.
const t3 = fakeTransport([
  { status: 429, json: { detail: "API requests too frequent" } },
  { status: 200, json: { success: true } },
]);
const vast3 = new VastClient({ apiKey: "test-key", transport: t3.transport, sleep: async () => {} });
await vast3.setState(5, "stopped");
assert.equal(t3.calls.length, 2, "a 429 must be retried");
console.log("vast retry/404 ok");

// --- callback.ts ---------------------------------------------------------
const tok = signWorkerToken("job-a", 3600);
const okToken = verifyWorkerToken(tok, "job-a");
assert.equal(okToken.ok, true);
assert.equal(okToken.ok && okToken.jobId, "job-a");

// A token signed for another job is not authority over this one.
const crossJob = verifyWorkerToken(tok, "job-b");
assert.equal(crossJob.ok, false);
assert.match(crossJob.ok === false ? crossJob.reason : "", /another job/);

// Any byte flipped in the signature must be rejected. The *first* signature
// character is used on purpose: base64url of a 32-byte MAC is 43 chars, so the
// last character carries only 4 significant bits and flipping it can decode to
// the same bytes, which would make this check pass or fail at random.
const sigStart = tok.lastIndexOf(".") + 1;
const flipped = tok[sigStart] === "A" ? "B" : "A";
const tampered = verifyWorkerToken(tok.slice(0, sigStart) + flipped + tok.slice(sigStart + 1), "job-a");
assert.equal(tampered.ok, false);

assert.equal(verifyWorkerToken(signWorkerToken("job-a", -1), "job-a").ok, false, "expired must fail");
assert.equal(verifyWorkerToken(null, "job-a").ok, false, "missing must fail");
assert.equal(verifyWorkerToken("garbage", "job-a").ok, false, "malformed must fail");
console.log("callback tokens ok");

// --- storage.ts ----------------------------------------------------------
const storage = new StorageClient({
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  bucket: "hookclip",
  accessKey: "AKIATEST",
  secretKey: "secret",
});
const putUrl = storage.presign("PUT", "users/u1/jobs/j1/out/result.mp4", 600);
const parsed = new URL(putUrl);
assert.ok(parsed.searchParams.get("X-Amz-Signature"), "must be signed");
assert.ok(parsed.searchParams.get("X-Amz-Expires") === "600");
assert.ok(putUrl.startsWith("https://s3.example.test/hookclip/users/u1/jobs/j1/out/result.mp4"));
// Different keys must not produce the same signature.
assert.notEqual(
  storage.presign("PUT", "users/u1/jobs/j1/out/a.mp4", 600),
  storage.presign("PUT", "users/u2/jobs/j2/out/a.mp4", 600),
);
console.log("storage presign ok");

// --- runner.ts -----------------------------------------------------------
// A throwaway schema in the real Postgres instance, so the smoke test can
// backdate a row the way a restart with an old orphaned instance would look.
const dbUrl = testDatabaseUrl();
if (dbUrl === "") {
  console.error(
    "\nSMOKE TEST SKIPPED: set TEST_DATABASE_URL (or DATABASE_URL) to a Postgres\n" +
      "instance; the runner/reaper section needs a real SQL engine.",
  );
  process.exit(0);
}
const schema = "smoke_" + crypto.randomUUID().replace(/-/g, "_");
const store = new PostgresJobStore(dbUrl, { schema });
await store.migrate();
const spec = parseJobRequest(
  {
    source: { kind: "url", url: "https://example.test/clip.mp4" },
    steps: [
      { op: "trim", value: { start_s: 2, end_s: 8 } },
      { op: "fit", value: { aspect: "9:16", fit: "pad" } },
      { op: "deliver", value: { preset: "reels" } },
    ],
  },
  "user_alice",
  "11111111-1111-4111-8111-111111111111",
);
const job = await store.create({
  job_id: "11111111-1111-4111-8111-111111111111",
  user_id: "user_alice",
  spec,
});

const runner = new JobRunner({ store, vast, storage, baseUrl: "https://api.hookclip.test" });
const manifest = runner.buildManifest(job, spec);

assert.equal(manifest.job_id, job.job_id);
assert.equal(manifest.steps.length, 3);
assert.equal(manifest.source.kind, "url");
// No absolute path and no presigned URL may appear in argv.
for (const step of manifest.steps) {
  for (const arg of step.args) {
    assert.ok(!arg.startsWith("/"), `absolute path leaked into argv: ${arg}`);
    assert.ok(!arg.includes("X-Amz-Signature"), `presigned URL leaked into argv: ${arg}`);
  }
}
// Every upload key must belong to this job's prefix.
assert.ok(manifest.uploads["result.mp4"]!.url.includes("/users/user_alice/jobs/"));
assert.ok(!manifest.uploads["result.mp4"]!.url.includes("user_bob"));
// Callback tokens must be bound to this job.
const progressToken = decodeURIComponent(new URL(manifest.progress_url).searchParams.get("token")!);
const progressAuth = verifyWorkerToken(progressToken, job.job_id);
assert.equal(progressAuth.ok, true);
assert.equal(verifyWorkerToken(progressToken, "some-other-job").ok, false);

await store.setManifest(job.job_id, JSON.stringify(manifest));
assert.deepEqual(JSON.parse((await store.getManifest(job.job_id))!), manifest);
console.log("runner manifest ok:", manifest.steps.map((s) => s.script).join(" -> "));
console.log("argv sample:", JSON.stringify(manifest.steps[0]!.args));

// Reaper: an untracked instance past the grace window must be destroyed, since
// an instance billing with no live job is a money leak.
await store.trackInstance(999, job.job_id, "user_alice", 101);
await store.setStatus(job.job_id, "failed", { error: "deliberate" });
// Backdate the row from a second connection, the way an old orphan from a
// previous process would look after a restart.
{
  const side = new PostgresJobStore(dbUrl, { schema });
  await side.sql`
    UPDATE instances SET created_at = ${new Date(Date.now() - 10 * 60_000).toISOString()}::timestamptz
    WHERE vast_instance_id = 999`;
  await side.close();
}
const t4 = fakeTransport([{ status: 200, json: { success: true } }]);
const vast4 = new VastClient({ apiKey: "k", transport: t4.transport });
const reaperRunner = new JobRunner({ store, vast: vast4, storage, baseUrl: "https://api.hookclip.test" });
await reaperRunner.tick();
assert.equal((await store.undestroyedInstances()).length, 0, "reaper must destroy the orphan");
assert.equal(t4.calls[0]?.method, "DELETE");
console.log("reaper ok: destroyed orphaned instance 999");

// A *fresh* row must be left alone: it may be mid-creation.
await store.trackInstance(1000, job.job_id, "user_alice", 101);
const t5 = fakeTransport([]);
const vast5 = new VastClient({ apiKey: "k", transport: t5.transport });
await new JobRunner({ store, vast: vast5, storage, baseUrl: "https://api.hookclip.test" }).tick();
assert.equal(t5.calls.length, 0, "reaper must not touch a just-created instance");
assert.equal((await store.undestroyedInstances()).length, 1);
console.log("reaper grace window ok");

await store.sql.unsafe(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`);
await store.close();
console.log("\nSMOKE TEST PASSED");
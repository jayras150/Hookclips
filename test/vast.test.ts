// The GPU-selection policy is the single place that decides how much a job can
// cost, so it is tested at the boundary where the request body is built and at
// the boundary where the cheapest surviving host is chosen.
//
// Two invariants matter and neither is observable from the outside unless they
// are asserted directly:
//   1. every hard filter travels in the request body, so Vast discards
//      candidates instead of us renting them and hoping;
//   2. the list comes back in ascending price order, because "cheapest first"
//      is implemented as "take index 0 of an ordered list" further up.

import { test } from "node:test";
import assert from "node:assert/strict";

import { VastClient, type Offer } from "../src/vast.ts";

const KEY = "test-key-not-a-real-credential";

/** Capture the request body and reply with the offers the test wants to see. */
function fakeVast(offers: Array<Partial<Offer>>) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  const client = new VastClient({
    apiKey: KEY,
    baseUrl: "http://vast.invalid",
    maxRetries: 0,
    transport: async (method, path, body) => {
      sent.push({ method, path, body });
      return { status: 200, json: { offers } };
    },
  });
  return { client, sent };
}

function offer(over: Partial<Offer> & { id: number; dph_total: number }): Partial<Offer> {
  return {
    gpu_name: "RTX_3060",
    num_gpus: 1,
    reliability: 0.99,
    geolocation: "EU",
    cuda_max_good: 12.4,
    cpu_cores: 12,
    disk_space: 80,
    inet_up: 500,
    inet_down: 500,
    ...over,
  };
}

test("offers are requested cheapest first", async () => {
  const { client, sent } = fakeVast([
    offer({ id: 3, dph_total: 0.09 }),
    offer({ id: 1, dph_total: 0.02 }),
    offer({ id: 2, dph_total: 0.05 }),
  ]);

  const got = await client.searchOffers({ maxPricePerHour: 0.13 });

  assert.deepEqual(
    got.map((o) => o.id),
    [1, 2, 3],
    "the returned ladder must be ascending in price regardless of server order",
  );
  assert.deepEqual(sent[0].body && (sent[0].body as { order?: unknown }).order, [
    ["dph_total", "asc"],
  ]);
});

test("every hard filter reaches the request body", async () => {
  const { client, sent } = fakeVast([]);

  await client.searchOffers({
    maxPricePerHour: 0.13,
    minCpuCores: 8,
    minDiskGb: 40,
    minInetUpMbps: 300,
    minInetDownMbps: 300,
    minReliability: 0.95,
  });

  const body = sent[0].body as Record<string, Record<string, number>>;
  assert.deepEqual(body.dph_total, { lte: 0.13 }, "price is an inclusive ceiling");
  assert.deepEqual(body.cpu_cores, { gte: 8 });
  assert.deepEqual(body.disk_space, { gte: 40 });
  assert.deepEqual(body.inet_up, { gte: 300 });
  assert.deepEqual(body.inet_down, { gte: 300 });
  assert.deepEqual(body.reliability, { gte: 0.95 });
});

test("the cuda floor is sent and survives a server that ignores it", async () => {
  const { client, sent } = fakeVast([
    // Live failure: a 12.4 host booted fine and then encoded on the CPU because
    // its driver refused the ffmpeg build's NVENC SDK.
    offer({ id: 1, dph_total: 0.02, cuda_max_good: 12.4 }),
    offer({ id: 2, dph_total: 0.03, cuda_max_good: 13.0 }),
    offer({ id: 3, dph_total: 0.04, cuda_max_good: 13.1 }),
    offer({ id: 4, dph_total: 0.05, cuda_max_good: null }),
  ]);

  const got = await client.searchOffers({ minCuda: 13.1 });

  assert.deepEqual((sent[0].body as Record<string, Record<string, number>>).cuda_max_good, { gte: 13.1 });
  assert.deepEqual(
    got.map((o) => o.id),
    [3],
    "an unknown cuda version must not be rented, and 13.0 is not 13.1",
  );
});

test("no cuda floor leaves the list untouched", async () => {
  const { client, sent } = fakeVast([offer({ id: 1, dph_total: 0.02, cuda_max_good: 12.4 })]);
  const got = await client.searchOffers({ maxPricePerHour: 0.13 });
  assert.equal((sent[0].body as Record<string, unknown>).cuda_max_good, undefined);
  assert.deepEqual(got.map((o) => o.id), [1]);
});

test("no gpu name filter means any cheap gpu", async () => {
  const { client, sent } = fakeVast([]);

  await client.searchOffers({ gpuNames: [] });
  const body = sent[0].body as Record<string, unknown>;
  assert.equal(body.gpu_name, undefined, "an empty list must omit the key, not send []");

  const second = fakeVast([]);
  await second.client.searchOffers({ gpuNames: ["RTX_4090", "A100"] });
  assert.deepEqual((second.sent[0].body as Record<string, unknown>).gpu_name, {
    in: ["RTX_4090", "A100"],
  });
});

test("the price ceiling is inclusive and survives a server that ignores it", async () => {
  const { client } = fakeVast([
    offer({ id: 1, dph_total: 0.1299 }),
    // Exactly at the ceiling: must be kept, "max price" means "at most".
    offer({ id: 2, dph_total: 0.13 }),
    // One hundredth of a cent over: must never be rented.
    offer({ id: 3, dph_total: 0.1301 }),
    offer({ id: 4, dph_total: 0.5 }),
  ]);

  const got = await client.searchOffers({ maxPricePerHour: 0.13 });

  assert.deepEqual(
    got.map((o) => o.dph_total),
    [0.1299, 0.13],
    "an over-budget offer must be dropped even when the server returns it",
  );
});

test("spec violations are filtered by the server, but unusable offers are dropped", async () => {
  const { client } = fakeVast([
    offer({ id: 1, dph_total: 0.05 }),
    // No id: indistinguishable from a different host on retry, so unusable.
    { ...offer({ id: 0, dph_total: 0.01 }), id: undefined } as unknown as Partial<Offer>,
    // No price: cannot be checked against the ceiling, so unusable.
    { ...offer({ id: 9, dph_total: 0 }), dph_total: undefined } as unknown as Partial<Offer>,
    { id: 4, dph_total: 0.08 } as Partial<Offer>,
  ]);

  const got = await client.searchOffers({ maxPricePerHour: 0.13 });

  assert.deepEqual(got.map((o) => o.id), [1, 4]);
  assert.equal(got[1].cpu_cores, null, "missing host facts stay null, never NaN");
  assert.equal(got[1].inet_down, null);
});

test("the ladder climbs only as far as the ceiling allows", async () => {
  const { client } = fakeVast([
    offer({ id: 1, dph_total: 0.02 }),
    offer({ id: 2, dph_total: 0.06 }),
    offer({ id: 3, dph_total: 0.13 }),
  ]);

  const ladder = await client.searchOffers({ maxPricePerHour: 0.13 });

  // What the runner does: burn the cheapest, then take the next one up. It must
  // never skip a rung, because a skipped rung is money spent for nothing.
  const rejected = new Set<number>();
  const order: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const next = ladder.find((o) => !rejected.has(o.id));
    assert.ok(next, "a rung must remain while any rung is unburnt");
    order.push(next.id);
    rejected.add(next.id);
  }
  assert.deepEqual(order, [1, 2, 3], "each failure advances exactly one rung");
  assert.equal(ladder.find((o) => !rejected.has(o.id)), undefined);
});

  test("the orphan reaper lists without an order_by that Vast rejects", async () => {
    // Vast answers 400 "order_by must be a list of dicts" to a flat
    // `order_by=created_at_desc`, and a reaper that cannot list never reaps.
    const paths: string[] = [];
    const client = new VastClient({
      apiKey: KEY,
      baseUrl: "http://vast.invalid",
      maxRetries: 0,
      transport: async (_method, path) => {
        paths.push(path);
        return { status: 200, json: { instances: [] } };
      },
    });

    const got = await client.listInstances();

    assert.deepEqual(got, []);
    assert.equal(paths.length, 1);
    assert.ok(!paths[0].includes("order_by"), `path must not carry order_by: ${paths[0]}`);
  });

      test("requestLogs returns the presigned URL verbatim", async () => {
        // Live regression: the code appended `&owner=me&apikey=` to Vast's presigned
        // log URL. That parameter is part of the SigV4 canonical request, so every
        // fetch failed with SignatureDoesNotMatch and an instance could never be
        // inspected while it was running.
        const signed =
          "https://s3.vast.ai/logs/abc123.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef";
        const client = new VastClient({
          apiKey: KEY,
          baseUrl: "http://vast.invalid",
          maxRetries: 0,
          transport: async () => ({ status: 200, json: { result_url: signed } }),
        });

        const url = await client.requestLogs(64241900, { daemonLogs: false });

        assert.equal(url, signed, "a modified URL no longer verifies against the signature");
        assert.ok(!url.includes("apikey="), "never append credentials to a presigned URL");
      });

      test("requestLogs distinguishes container logs from build logs", async () => {
        const sent: Array<{ path: string; body: unknown }> = [];
        const client = new VastClient({
          apiKey: KEY,
          baseUrl: "http://vast.invalid",
          maxRetries: 0,
          transport: async (_method, path, body) => {
            sent.push({ path, body });
            return { status: 200, json: { result_url: "https://s3.vast.ai/x" } };
          },
        });

        await client.requestLogs(1, { daemonLogs: false });
        await client.requestLogs(1, {});

        assert.equal((sent[0].body as { daemon_logs: string }).daemon_logs, "false");
        assert.equal((sent[1].body as { daemon_logs: string }).daemon_logs, "true");
      });

      test("the bootstrap uploads its log on exit, so `exec` must not replace the shell", async () => {
        // Live regression: `exec /opt/hookclip/job.sh` replaced the shell image and
        // silently dropped the EXIT trap, so bootstrap.log was never PUT to S3 even
        // for jobs that succeeded. The script must run as a child and forward status.
        const { buildOnstart } = await import("../src/vast.ts");
        const script = buildOnstart({
          scriptUrl: "https://example.test/api/worker/j1/bootstrap?token=t",
          jobId: "j1",
        });

        assert.ok(script.includes("trap flush_bootlog EXIT"), "the log flush must be armed");
        assert.ok(!/^\s*exec \/opt\/hookclip\/job\.sh/m.test(script), "exec discards the EXIT trap and loses the log");

        const runLine = script.split("\n").find((l) => l.includes("job.sh;")) ?? "";
        assert.ok(runLine.startsWith("/opt/hookclip/job.sh;"), `job.sh must run as a child: ${runLine}`);
        assert.ok(script.includes("exit $rc"), "the child status must be forwarded");
      });
/**
 * Backend entrypoint.
 *
 * Wires the four seams together and starts two loops:
 *
 *   * an HTTP server for the browser API and the GPU-worker callbacks;
 *   * the job runner's scheduling tick, which rents and destroys instances.
 *
 * Everything external is injectable via env so the same process runs locally
 * with fakes, in CI with mocks, and in production with real credentials.
 */

import { createServer } from "node:http";

import { createRouter } from "./api/router.ts";
import { clerkConfigured } from "./auth.ts";
import { JobRunner, DEFAULT_RUNNER_CONFIG, type RunnerConfig } from "./runner.ts";
import { PostgresJobStore, defaultDatabaseUrl } from "./store.ts";
import { StorageClient } from "./storage.ts";
import { VastClient } from "./vast.ts";

const PORT = Number(process.env.PORT ?? "8787");
const HOST = process.env.HOST ?? "0.0.0.0";
const TICK_MS = Number(process.env.RUNNER_TICK_MS ?? "5000");

/** True when a value is a real setting, not empty and not a `[...]` placeholder. */
function isConfigured(value: string | undefined): boolean {
  const v = (value ?? "").trim();
  return v.length > 0 && !/^\[.*\]$/.test(v);
}

function banner(): void {
  const rows: Array<[string, boolean]> = [
    ["Postgres", isConfigured(defaultDatabaseUrl())],
    ["Clerk", clerkConfigured()],
    ["Vast.ai", isConfigured(process.env.VAST_API_KEY)],
    ["S3 storage", isConfigured(process.env.S3_ENDPOINT)],
    ["Public base URL", isConfigured(process.env.PUBLIC_BASE_URL)],
  ];
  console.log("hookclip backend starting");
  for (const [label, ok] of rows) {
    console.log(`  ${ok ? "[ok]  " : "[--]  "} ${label}${ok ? "" : " (configure with env)"}`);
  }
}

/**
 * Configuration the runner cannot safely invent.
 *
 * Each entry is checked for a real value *and* for a leftover `[...]` placeholder,
 * because a placeholder is a non-empty string that would otherwise sail through
 * as a credential and produce a confusing API error (or, worse, a real request
 * signed with the literal text `[VAST_API_KEY]`).
 */
function runnerReadiness(): string[] {
  const checks: Array<[string, string | undefined]> = [
    ["VAST_API_KEY", process.env.VAST_API_KEY],
    ["S3_ENDPOINT", process.env.S3_ENDPOINT],
    ["S3_BUCKET", process.env.S3_BUCKET],
    ["S3_ACCESS_KEY", process.env.S3_ACCESS_KEY],
    ["S3_SECRET_KEY", process.env.S3_SECRET_KEY],
    ["PUBLIC_BASE_URL", process.env.PUBLIC_BASE_URL],
    ["WORKER_IMAGE", process.env.WORKER_IMAGE],
    ["WORKER_CALLBACK_SECRET", process.env.WORKER_CALLBACK_SECRET],
  ];
  return checks
      .filter(([, value]) => !isConfigured(value))
    .map(([name]) => name);
}

async function main(): Promise<void> {
  banner();

  const store = new PostgresJobStore(defaultDatabaseUrl());
  await store.migrate();
  const storage = new StorageClient();
  const vast = new VastClient();

  const runnerConfig: Partial<RunnerConfig> = { ...DEFAULT_RUNNER_CONFIG };
  const runner = new JobRunner({
    store,
    vast,
    storage,
    config: runnerConfig,
    baseUrl: process.env.PUBLIC_BASE_URL ?? "[PUBLIC_BASE_URL]",
  });

  const handler = createRouter({ store, storage });
  const server = createServer((req, res) => handler(req, res));

  server.listen(PORT, HOST, () => {
    console.log(`  listening on http://${HOST}:${PORT}`);
  });

  // The runner is the only component that spends money, so it is opt-out: a
  // local UI-only session can set RUNNER_ENABLED=0 and never rent a GPU.
  const missing = runnerReadiness();
  const runnerWanted = process.env.RUNNER_ENABLED !== "0";
  if (runnerWanted && missing.length > 0) {
    console.error(
      `  runner NOT started: set ${missing.join(", ")}\n` +
        "  (the HTTP API is still up; set RUNNER_ENABLED=0 to silence this)",
    );
  } else if (runnerWanted) {
    runner.start(TICK_MS);
    console.log(`  runner ticking every ${TICK_MS}ms`);
  } else {
    console.log("  runner disabled (RUNNER_ENABLED=0)");
  }

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\n${signal} received, shutting down`);
    // Order matters: stop scheduling first so no new instance is rented while
    // we are tearing down. Instances left mid-job are swept by the reaper on
    // the next process's first tick, which is why `instances` is persisted.
    runner.stop();
      server.close(async () => {
        await store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });

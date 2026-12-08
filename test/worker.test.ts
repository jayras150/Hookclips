// The worker's outbound HTTP is behind Cloudflare bot protection in production,
// which answers the stdlib default `Python-urllib/x` User-Agent with a 403.
// Live symptom (job e88c214d): bootstrap and yt-dlp ran, but every
// progress/finish beacon was rejected, so the backend kept the job `running`
// until the user canceled and the GPU sat idle.
//
// This runs the real `run_job.py` against a local stub and asserts the exact
// thing that was broken: the User-Agent on progress and finish, and that the
// terminal status actually reaches the backend.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const RUNNER = new URL("../src/worker/run_job.py", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

interface Seen {
  method: string;
  path: string;
  userAgent: string;
  body: string;
}

test("the worker identifies itself on progress and finish, and reports terminal status", async () => {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({
        method: req.method ?? "GET",
        path: (req.url ?? "").split("?")[0]!,
        userAgent: String(req.headers["user-agent"] ?? ""),
        body,
      });
      if ((req.url ?? "").startsWith("/src.mp4")) {
        res.writeHead(200, { "content-type": "video/mp4" }).end("not really a video");
        return;
      }
      res.writeHead(204).end();
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  const work = await mkdtemp(join(tmpdir(), "hookclip-worker-"));
  const manifestPath = join(work, "manifest.json");
  await writeFile(
    manifestPath,
    JSON.stringify({
      job_id: "11111111-1111-4111-8111-111111111111",
      // An empty plan makes run_steps fail fast, which is exactly the path that
      // calls finish(failed) -- the completion signal that was being 403'd.
      source: { kind: "upload", download_url: `${base}/src.mp4` },
      staged: {},
      steps: [],
      uploads: {},
      progress_url: `${base}/progress`,
      finish_url: `${base}/finish`,
      artifact_url: `${base}/artifact`,
    }),
  );

  try {
    const code = await new Promise<number>((resolve) => {
      const child = spawn("python3", [RUNNER, manifestPath], {
        env: {
          ...process.env,
          HOOKCLIP_WORKDIR: work,
          HOOKCLIP_ALLOW_HTTP: "1",
          HOOKCLIP_JOB_ID: "11111111-1111-4111-8111-111111111111",
        },
        stdio: "ignore",
      });
      child.on("exit", (c) => resolve(c ?? -1));
    });
    assert.equal(code, 0, "a reported failure still exits 0");

    const progress = seen.find((s) => s.path === "/progress");
    const finish = seen.find((s) => s.path === "/finish");
    assert.ok(progress, "the worker must beacon before the source download");
    assert.ok(finish, "the worker must always report a terminal status");

    for (const call of [progress, finish]) {
      assert.equal(call.userAgent, "HookClip-Worker/1.0", `${call.path} must not use the Python default UA`);
      assert.ok(!/python-urllib/i.test(call.userAgent), `${call.path} used a UA Cloudflare blocks`);
    }
    assert.equal(JSON.parse(finish.body).status, "failed");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await rm(work, { recursive: true, force: true });
  }
});

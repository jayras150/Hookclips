/**
 * Test helper: build a worker manifest from the real backend code.
 *
 * `tools/verify_worker.py` needs a manifest whose `steps[].args` come from
 * `src/steps.ts` `toCommand` — not from a hand-written fixture — otherwise the
 * end-to-end test would only prove that my expectations match my expectations.
 *
 *   node --experimental-strip-types tools/emit_manifest.ts <plan.json> <cloud.json>
 *
 * `plan.json`   = `{steps: [...]}` using the UI tokens.
 * `cloud.json`  = the source/staged/uploads/callback URLs of the fake cloud.
 */

import { readFileSync } from "node:fs";

import { parseJobRequest, planJob, toCommand } from "../src/steps.ts";

const [planPath, cloudPath] = process.argv.slice(2);
if (!planPath || !cloudPath) {
  console.error("usage: emit_manifest.ts <plan.json> <cloud.json>");
  process.exit(2);
}

const USER_ID = "user_verify0000000000000000";
const JOB_ID = "11111111-1111-4111-8111-111111111111";

const plan = JSON.parse(readFileSync(planPath, "utf8")) as { steps: unknown[] };
const cloud = JSON.parse(readFileSync(cloudPath, "utf8")) as Record<string, unknown>;

const spec = parseJobRequest(
  { source: { kind: "upload", key: `users/${USER_ID}/jobs/${JOB_ID}/input/source.mp4` }, steps: plan.steps },
  USER_ID,
  JOB_ID,
);

const steps = planJob(spec).map(({ index, step, label }) => {
  const cmd = toCommand(step);
  return { index, script: cmd.script, args: cmd.args, produces: cmd.produces, label };
});

process.stdout.write(
  JSON.stringify({
    job_id: JOB_ID,
    source: cloud.source,
    staged: cloud.staged,
    uploads: cloud.uploads,
    progress_url: cloud.progress_url,
    finish_url: cloud.finish_url,
    artifact_url: cloud.artifact_url,
    steps,
  }),
);
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJobRequest, toCommand, planJob, ValidationError, LIMITS, TOK_IN, TOK_OUT, TOK_STAGED } from "../src/steps.ts";
import type { CaptionPreset, EditStep, JobSpec } from "../src/types.ts";

const USER = "user_2abcDEFghi";
const JOB = "3f2a9c10-1b2c-4d5e-8f90-abcdef123456";
const UPLOAD_KEY = `users/${USER}/jobs/${JOB}/input/source.mp4`;

function ok(body: unknown): JobSpec {
  return parseJobRequest(body, USER, JOB);
}

function rejects(body: unknown, field: string): void {
  assert.throws(
    () => parseJobRequest(body, USER, JOB),
    (err: unknown) => err instanceof ValidationError && err.field.startsWith(field),
  );
}

test("accepts a URL job and freezes the spec", () => {
  const spec = ok({
    source: { kind: "url", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    steps: [{ op: "deliver", value: { preset: "reels", fit: "crop" } }],
  });
  assert.equal(spec.source.kind, "url");
  assert.equal(spec.steps.length, 1);
  assert.equal(spec.options.gpu, true);
  assert.equal(spec.options.codec, "h264");
  assert.equal(spec.options.quality, 18);
});

test("rejects a non-http scheme and metadata hosts", () => {
  rejects({ source: { kind: "url", url: "file:///etc/passwd" }, steps: [{ op: "speed", value: { factor: 2 } }] }, "source.url");
  rejects({ source: { kind: "url", url: "http://169.254.169.254/latest/meta-data" }, steps: [{ op: "speed", value: { factor: 2 } }] }, "source.url");
  rejects({ source: { kind: "url", url: "http://localhost:8080/a.mp4" }, steps: [{ op: "speed", value: { factor: 2 } }] }, "source.url");
});

test("an upload key must sit inside this user's own job prefix", () => {
  const spec = ok({ source: { kind: "upload", key: UPLOAD_KEY }, steps: [{ op: "speed", value: { factor: 2 } }] });
  assert.equal(spec.source.kind, "upload");

  // Another user's prefix, and a traversal attempt, must both fail.
  rejects({ source: { kind: "upload", key: `users/user_OTHER/jobs/${JOB}/input/a.mp4` }, steps: [{ op: "speed", value: { factor: 2 } }] }, "source.key");
  rejects({ source: { kind: "upload", key: `users/${USER}/jobs/${JOB}/input/../../secret.mp4` }, steps: [{ op: "speed", value: { factor: 2 } }] }, "source.key");
});

test("no-op choices are dropped rather than executed", () => {
  const spec = ok({
    source: { kind: "url", url: "https://v.example.com/a.mp4" },
    steps: [
      { op: "look", value: { preset: "none" } },
      { op: "fit", value: { aspect: "keep" } },
      { op: "audio_clean", value: { preset: "none" } },
      { op: "graphics", value: { template: "none" } },
      { op: "transition", value: { preset: "none" } },
      { op: "speed", value: { factor: 1 } },
      { op: "deliver", value: { preset: "shorts" } },
    ],
  });
  assert.deepEqual(spec.steps.map((s) => s.op), ["deliver"]);
});

test("an all-no-op job is rejected", () => {
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "look", value: { preset: "none" } }] }, "steps");
});

test("a transition lowers to a single-clip fade, not a cross-dissolve", () => {
  // A two-clip xfade is impossible in a one-clip linear chain, so `transition`
  // must produce a fade on that clip. This test pins the semantics.
  const spec = ok({
    source: { kind: "url", url: "https://v.example.com/a.mp4" },
    steps: [
      { op: "transition", value: { preset: "fade" } },
      { op: "deliver", value: { preset: "reels" } },
    ],
  });
  const fade = toCommand(spec.steps[0]);
  assert.equal(fade.script, "fit.py");
  assert.ok(fade.args.includes("--fade-in") && fade.args.includes("--fade-out"));
  // It must never claim to be a cross-clip join.
  assert.ok(!fade.args.includes("--transition"));

  const fast = ok({
    source: { kind: "url", url: "https://v.example.com/a.mp4" },
    steps: [
      { op: "transition", value: { preset: "fadefast" } },
      { op: "deliver", value: { preset: "reels" } },
    ],
  });
  assert.ok(toCommand(fast.steps[0]).args.includes("0.3"));
});

test("a transition cannot be a cross-dissolve token", () => {
  // These belong to join.py's multi-clip API and must be rejected here rather
  // than silently accepted and mis-executed.
  for (const bad of ["dissolve", "wipeleft", "circleopen"]) {
    rejects(
      {
        source: { kind: "url", url: "https://v.example.com/a.mp4" },
        steps: [{ op: "transition", value: { preset: bad } }],
      },
      "steps[0].preset",
    );
  }
});

test("unknown tokens and out-of-range numbers are rejected", () => {
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "deliver", value: { preset: "--exec=evil" } }] }, "steps[0].preset");
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "speed", value: { factor: 100 } }] }, "steps[0].factor");
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "totally-not-a-step" }] }, "steps[0].op");
});

test("trim must keep a sane duration", () => {
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "trim", value: { start_s: 10, end_s: 10.1 } }] }, "steps[0].end_s");
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [{ op: "trim", value: { start_s: -5, end_s: 30 } }] }, "steps[0].start_s");
});

test("step count and delivery position are enforced", () => {
  const deliver = { op: "deliver", value: { preset: "reels" } };
  rejects(
    { source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [deliver, { op: "speed", value: { factor: 2 } }] },
    "steps",
  );
  rejects(
    { source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: [deliver, deliver] },
    "steps",
  );
});

test("a title with shell metacharacters stays a single argv element", () => {
  const spec = ok({
    source: { kind: "url", url: "https://v.example.com/a.mp4" },
    steps: [{ op: "graphics", value: { template: "hook", title: "hi; rm -rf / $(whoami)" } }],
  });
  const cmd = toCommand(spec.steps[0]);
  const titleIndex = cmd.args.indexOf("--title");
  assert.equal(cmd.args[titleIndex + 1], "hi; rm -rf / $(whoami)");
  assert.ok(!cmd.args.some((a) => a.includes("rm -rf") && a !== "hi; rm -rf / $(whoami)"));
});

test("argv is well formed for every op", () => {
  const steps: EditStep[] = [
    { op: "trim", step_id: "s1", start_s: 1.5, end_s: 12 },
    { op: "fit", step_id: "s2", aspect: "9:16", mode: "crop" },
    { op: "look", step_id: "s3", preset: "warm" },
    { op: "audio_clean", step_id: "s4", preset: "denoise" },
    { op: "graphics", step_id: "s5", template: "title", title: "Hello", start_s: 0, duration_s: 3 },
    { op: "speed", step_id: "s6", factor: 2 },
    { op: "deliver", step_id: "s7", preset: "reels", fit: "crop" },
  ];
  for (const step of steps) {
      const cmd = toCommand(step);
    assert.ok(cmd.script.endsWith(".py"), `${step.op} maps to a script`);
    assert.equal(cmd.args.filter((a) => a === "-o").length, 1, `${step.op} sets exactly one output`);
    assert.ok(cmd.args.includes("--json"), `${step.op} asks for JSON`);
      assert.ok(cmd.args.includes(TOK_IN), `${step.op} passes the input token as its own element`);
      assert.ok(cmd.args.includes(TOK_OUT), `${step.op} writes through the output token`);
      // No real path may ever appear in argv: that is what keeps the worker from
      // trusting backend-supplied filesystem locations.
      assert.ok(!cmd.args.some((a) => a.includes("/") && !a.startsWith(TOK_STAGED)), `${step.op} leaks no absolute path`);
    assert.equal(cmd.args[cmd.args.length - 1] !== undefined, true);
  }
});

test("captions reject a traversal in the srt key", () => {
  rejects(
    {
      source: { kind: "upload", key: UPLOAD_KEY },
      steps: [{ op: "captions", value: { preset: "clean", srt_key: `users/${USER}/jobs/${JOB}/input/../../x.srt` } }],
    },
    "steps[0]",
  );
});

test("captions reject another user's srt", () => {
  rejects(
    {
      source: { kind: "upload", key: UPLOAD_KEY },
      steps: [{ op: "captions", value: { preset: "clean", srt_key: `users/user_OTHER/jobs/${JOB}/input/c.srt` } }],
    },
    "steps[0]",
  );
});

test("captions accept a legitimate srt key and keep it inside the job dir", () => {
  const srtKey = `users/${USER}/jobs/${JOB}/input/captions.srt`;
  const spec = ok({
    source: { kind: "upload", key: UPLOAD_KEY },
    steps: [{ op: "captions", value: { preset: "karaoke", srt_key: srtKey } }],
  });
  const cmd = toCommand(spec.steps[0]);
  const srtIndex = cmd.args.indexOf("--srt");
    assert.equal(cmd.args[srtIndex + 1], `${TOK_STAGED}/captions.srt`);
  assert.ok(cmd.args.includes("--karaoke"));
});

  test("captions without an srt are refused, not silently burned empty", () => {
    rejects(
      {
        source: { kind: "url", url: "https://v.example.com/a.mp4" },
        steps: [{ op: "captions", value: { preset: "bold" } }],
      },
      "steps[0].srt_key",
    );
  });

test("planJob keeps submission order and labels every step", () => {
  const spec = ok({
    source: { kind: "url", url: "https://v.example.com/a.mp4" },
    steps: [{ op: "trim", value: { start_s: 0, end_s: 15 } }, { op: "deliver", value: { preset: "x" } }],
  });
  const plan = planJob(spec);
  assert.deepEqual(plan.map((p) => p.index), [0, 1]);
  assert.deepEqual(plan.map((p) => p.step.op), ["trim", "deliver"]);
  assert.ok(plan.every((p) => p.label.length > 0));
});

test("limits are enforced", () => {
  const many = Array.from({ length: LIMITS.maxSteps + 1 }, () => ({ op: "speed", value: { factor: 2 } }));
  rejects({ source: { kind: "url", url: "https://v.example.com/a.mp4" }, steps: many }, "steps");
});
test("the GPU toggle reaches the encoders and skips the audio path", () => {
  const steps: EditStep[] = [
    { op: "trim", step_id: "s1", start_s: 0, end_s: 10 },
    { op: "fit", step_id: "s2", aspect: "9:16", mode: "pad" },
    { op: "look", step_id: "s3", preset: "warm" },
    { op: "look", step_id: "s4", preset: "sdr" },
    { op: "audio_clean", step_id: "s5", preset: "denoise" },
    { op: "graphics", step_id: "s6", template: "hook", title: "Hi", start_s: 0, duration_s: 2 },
    { op: "transition", step_id: "s7", preset: "fade", duration_s: 0.5 },
    { op: "speed", step_id: "s8", factor: 2 },
    { op: "deliver", step_id: "s9", preset: "reels", fit: "crop" },
  ];

  for (const step of steps) {
    const on = toCommand(step, { gpu: true }).args;
    const off = toCommand(step, { gpu: false }).args;
    // `audio.py` has no `--hw` flag at all, so passing it would be an error the
    // user paid a GPU boot to discover.
    if (step.op === "audio_clean") {
      assert.ok(!on.includes("--hw"), "audio_clean must never receive --hw");
    } else {
      assert.ok(on.includes("--hw"), `${step.op} must honour the GPU toggle`);
    }
    assert.ok(!off.includes("--hw"), `${step.op} must stay on CPU when the toggle is off`);
  }
});

test("the GPU toggle defaults to off so an absent field never rents hardware", () => {
  const args = toCommand({ op: "deliver", step_id: "s", preset: "reels", fit: "pad" }).args;
  assert.ok(!args.includes("--hw"));
});

test("gpu=true puts --hw on every encoding step except audio and prores", () => {
  // The encoding steps. audio_clean never encodes video; prores is an editing
  // master and NVENC has no ProRes encoder, so it stays on CPU by design.
  const srtKey = `users/${USER}/jobs/${JOB}/input/c.srt`;
  const steps: EditStep[] = [
    { op: "trim", step_id: "s1", start_s: 0, end_s: 1 },
    { op: "fit", step_id: "s2", aspect: "9:16", mode: "pad" },
    { op: "look", step_id: "s3", preset: "warm" },
    { op: "audio_clean", step_id: "s4", preset: "denoise" },
    { op: "captions", step_id: "s5", srt_key: srtKey, preset: "classic" },
    { op: "graphics", step_id: "s6", template: "title", title: "Hi", start_s: 0, duration_s: 1 },
    { op: "transition", step_id: "s7", preset: "fade", duration_s: 0.5 },
    { op: "speed", step_id: "s8", factor: 2 },
    { op: "deliver", step_id: "s9", preset: "reels", fit: "pad" },
    { op: "deliver", step_id: "s10", preset: "prores", fit: "pad" },
  ];

  for (const step of steps) {
    const on = toCommand(step, { gpu: true }).args;
    const off = toCommand(step, { gpu: false }).args;
    if (step.op === "audio_clean") {
      assert.ok(!on.includes("--hw"), "audio_clean must never receive --hw");
    } else if (step.op === "deliver" && step.preset === "prores") {
      // ProRes is a CPU master by design.
      assert.ok(!on.includes("--hw"), "prores deliver must stay on CPU");
    } else {
      assert.ok(on.includes("--hw"), `${step.op} ${"preset" in step ? step.preset : ""} must honour --hw`);
    }
    assert.ok(!off.includes("--hw"), `${step.op} must stay on CPU when gpu=false`);
  }
});

test("every caption style builds argv without throwing", () => {
  const srtKey = `users/${USER}/jobs/${JOB}/input/c.srt`;
  for (const preset of [
    "classic", "bold-white", "neon-pop", "karaoke-word", "karaoke-sweep",
    "boxing", "capsule", "shadow-soft", "outline-thick", "top-banner",
    "cinematic", "retro-vhs", "neon-green", "fire", "ice", "gold",
    "black-box", "pop-yellow", "slide-up", "center-title", "karaoke-pop",
  ] as const) {
    const step: EditStep = { op: "captions", step_id: "s", srt_key: srtKey, preset };
    const cmd = toCommand(step);
    assert.ok(cmd.args.includes("--srt"), `${preset} builds with --srt`);
    assert.ok(cmd.args.includes("--mode"), `${preset} builds with --mode`);
    assert.ok(cmd.args.includes("burn"), `${preset} builds with burn mode`);
  }
});

test("karaoke-word style emits --karaoke and word", () => {
  const srtKey = `users/${USER}/jobs/${JOB}/input/c.srt`;
  const step: EditStep = { op: "captions", step_id: "s", srt_key: srtKey, preset: "karaoke-word" };
  const args = toCommand(step).args;
  assert.ok(args.includes("--karaoke"), "karaoke-word sets --karaoke");
  const idx = args.indexOf("--karaoke-style");
  assert.ok(idx >= 0, "karaoke-word sets --karaoke-style");
  assert.equal(args[idx + 1], "word", "karaoke-style value is word");
});

test("transcribe captions emit a Whisper step then a captions step", () => {
  const spec = ok({
    source: { kind: "upload", key: UPLOAD_KEY },
    steps: [{ op: "captions", value: { preset: "classic", transcribe: true } }],
  });
  assert.equal(spec.steps[0]!.op, "captions");
  assert.equal((spec.steps[0] as { transcribe?: boolean }).transcribe, true);
  assert.equal((spec.steps[0] as { srt_key: string | null }).srt_key, null);

  const plan = planJob(spec);
  assert.deepEqual(plan.map((p) => p.step.op), ["transcribe", "captions"]);
  assert.deepEqual(plan.map((p) => p.index), [0, 1]);
  assert.equal(plan[0]!.label, "Transcribe (Whisper GPU)");

  const tr = toCommand(plan[0]!.step);
  assert.equal(tr.script, "transcribe");
  assert.deepEqual(tr.args, [TOK_IN, `${TOK_STAGED}/auto.srt`]);
  assert.equal(tr.produces, null);

  const burn = toCommand(plan[1]!.step);
  assert.equal(burn.script, "caption.py");
  const srtIndex = burn.args.indexOf("--srt");
  assert.equal(burn.args[srtIndex + 1], `${TOK_STAGED}/auto.srt`);
});

test("non-transcribe captions without an srt are still rejected", () => {
  rejects(
    {
      source: { kind: "url", url: "https://v.example.com/a.mp4" },
      steps: [{ op: "captions", value: { preset: "classic", transcribe: false } }],
    },
    "steps[0].srt_key",
  );
});

test("legacy caption presets still parse and resolve", () => {
  const srtKey = `users/${USER}/jobs/${JOB}/input/c.srt`;
  for (const [legacy, modern] of [
    ["clean", "classic"],
    ["bold", "bold-white"],
    ["karaoke", "karaoke-sweep"],
  ] as const) {
    const spec = ok({
      source: { kind: "upload", key: UPLOAD_KEY },
      steps: [{ op: "captions", value: { preset: legacy, srt_key: srtKey } }],
    });
    const cmd = toCommand(spec.steps[0]);
    // Resolved style must produce the same args as the new id directly.
    const direct = toCommand({ op: "captions", step_id: "s", srt_key: srtKey, preset: modern as CaptionPreset });
    assert.deepEqual(cmd.args, direct.args, `${legacy} resolves to ${modern}`);
  }
});

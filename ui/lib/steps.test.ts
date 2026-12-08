import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJobBody, buildSteps, defaultForm } from "./steps.ts";
import type { EditorFormState } from "./steps.ts";

const deliver = (preset: string) => ({ op: "deliver", value: { preset, fit: "pad" } });

test("defaults: only the deliver step with the selected preset", () => {
  const form = { ...defaultForm(), deliver: "shorts" };
  assert.deepEqual(buildSteps(form, null), [deliver("shorts")]);
});

test("trim 10 -> 25 puts trim first", () => {
  const form: EditorFormState = { ...defaultForm(), trimPreset: "head_tail", trimStart: 10, trimEnd: 25 };
  assert.deepEqual(buildSteps(form, null), [
    { op: "trim", value: { start_s: 10, end_s: 25 } },
    deliver("reels"),
  ]);
});

test("trim end <= start throws", () => {
  const form: EditorFormState = { ...defaultForm(), trimPreset: "head_tail", trimStart: 10, trimEnd: 10 };
  assert.throws(() => buildSteps(form, null), /Detik selesai harus lebih besar dari detik mulai\./);
});

test("trim shorter than 0.5s throws", () => {
  const form: EditorFormState = { ...defaultForm(), trimPreset: "head_tail", trimStart: 10, trimEnd: 10.3 };
  assert.throws(() => buildSteps(form, null), /Potongan harus minimal 0,5 detik\./);
});

test("graphics without title throws", () => {
  const form: EditorFormState = { ...defaultForm(), graphics: "hook", graphicsTitle: "   " };
  assert.throws(() => buildSteps(form, null), /Isi teks judul, atau pilih 'Tidak ada'\./);
});

test("captions without srtKey transcribe on the GPU", () => {
  const form: EditorFormState = { ...defaultForm(), captions: "clean" };
  assert.deepEqual(buildSteps(form, null), [
    { op: "captions", value: { preset: "clean", srt_key: null, transcribe: true } },
    deliver("reels"),
  ]);
});

test("speed 1.5 lands before deliver", () => {
  const form: EditorFormState = { ...defaultForm(), speed: "1.5" };
  assert.deepEqual(buildSteps(form, null), [
    { op: "speed", value: { factor: 1.5 } },
    deliver("reels"),
  ]);
});

test("full form produces the exact ordered step array", () => {
  const form: EditorFormState = {
    ...defaultForm(),
    trimPreset: "head_tail",
    trimStart: 2,
    trimEnd: 20,
    aspect: "9:16",
    fitMode: "crop",
    look: "warm",
    audio: "voice",
    graphics: "title",
    graphicsTitle: "  Judul  ",
    captions: "bold",
    transition: "fade",
    speed: "0.5",
  };
  assert.deepEqual(buildSteps(form, "users/u/jobs/j/input/subs.srt"), [
    { op: "trim", value: { start_s: 2, end_s: 20 } },
    { op: "fit", value: { aspect: "9:16", mode: "crop" } },
    { op: "look", value: { preset: "warm" } },
    { op: "audio_clean", value: { preset: "voice" } },
    { op: "graphics", value: { template: "title", title: "Judul", start_s: 0.2, duration_s: 2.5 } },
    { op: "captions", value: { preset: "bold", srt_key: "users/u/jobs/j/input/subs.srt" } },
    { op: "transition", value: { preset: "fade" } },
    { op: "speed", value: { factor: 0.5 } },
    deliver("reels"),
  ]);
});

// --- buildJobBody ---------------------------------------------------------

test("buildJobBody: gpu mapping and quality coercion", () => {
  const off = buildJobBody({ ...defaultForm(), url: "https://x.test/v.mp4", gpu: "false", quality: "28" }, { jobId: null, sourceKey: null, srtKey: null }) as Record<string, unknown>;
  assert.equal((off.options as Record<string, unknown>).gpu, false);
  assert.equal((off.options as Record<string, unknown>).quality, 28);
  assert.equal(typeof (off.options as Record<string, unknown>).quality, "number");
  assert.equal((off.options as Record<string, unknown>).codec, "h264");
  assert.deepEqual((off as Record<string, unknown>).source, { kind: "url", url: "https://x.test/v.mp4" });

  const on = buildJobBody({ ...defaultForm(), url: "https://x.test/v.mp4", gpu: "true" }, { jobId: null, sourceKey: null, srtKey: null }) as Record<string, unknown>;
  assert.equal((on.options as Record<string, unknown>).gpu, true);
});

test("buildJobBody: job_id only when present; upload source uses the key", () => {
  const upload = { kind: "upload" as const };
  const form: EditorFormState = { ...defaultForm(), sourceKind: "upload" };
  const withId = buildJobBody(form, { jobId: "abc", sourceKey: "k/video.mp4", srtKey: null }) as Record<string, unknown>;
  assert.equal((withId as Record<string, unknown>).job_id, "abc");
  assert.deepEqual((withId as Record<string, unknown>).source, { ...upload, key: "k/video.mp4" });
  assert.deepEqual((withId as Record<string, unknown>).steps, [deliver("reels")]);

  const withoutId = buildJobBody(form, { jobId: null, sourceKey: "k/video.mp4", srtKey: null }) as Record<string, unknown>;
  assert.equal("job_id" in withoutId, false);
});

test("buildJobBody: blank url throws", () => {
  assert.throws(() => buildJobBody({ ...defaultForm(), url: "   " }, { jobId: null, sourceKey: null, srtKey: null }), /Isi tautan video\./);
});
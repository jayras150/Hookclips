import type { EditStep } from "./types";

/** Mirrors src/steps.ts exactly. A drift here is caught by tools/vet.ts. */
export const TOKENS = {
  aspect: ["keep", "9:16", "1:1", "16:9", "4:5"],
  fit: ["pad", "crop", "blur"],
  look: ["none", "warm", "cool", "mono", "vivid", "sdr"],
  audio: ["none", "voice", "denoise", "voice+denoise"],
  captions: [
    "none",
    "classic",
    "bold-white",
    "neon-pop",
    "karaoke-word",
    "karaoke-sweep",
    "boxing",
    "capsule",
    "shadow-soft",
    "outline-thick",
    "top-banner",
    "cinematic",
    "retro-vhs",
    "neon-green",
    "fire",
    "ice",
    "gold",
    "black-box",
    "pop-yellow",
    "slide-up",
    "center-title",
    "karaoke-pop",
  ],
  graphics: ["none", "hook", "title", "lower-third", "countdown", "progress"],
  transition: ["none", "fade", "fadefast", "fadeslow"],
  speed: ["1", "0.5", "2", "0.75", "1.5"],
  deliver: [
    "reels",
    "tiktok",
    "shorts",
    "youtube",
    "x",
    "linkedin",
    "facebook",
    "prores",
  ],
} as const;

export interface EditorFormState {
  sourceKind: "url" | "upload";
  url: string;
  trimPreset: "none" | "head_tail";
  trimStart: number;
  trimEnd: number;
  aspect: string;
  fitMode: string;
  look: string;
  audio: string;
  graphics: string;
  graphicsTitle: string;
  captions: string;
  transition: string;
  speed: string;
  quality: string;
  deliver: string;
  gpu: "true" | "false";
}

/** Default form mirrors web/app.js: first <option> of each select. */
export function defaultForm(): EditorFormState {
  return {
    sourceKind: "url",
    url: "",
    trimPreset: "none",
    trimStart: 0,
    trimEnd: 0,
    aspect: "keep",
    fitMode: "pad",
    look: "none",
    audio: "none",
    graphics: "none",
    graphicsTitle: "",
    captions: "none",
    transition: "none",
    speed: "1",
    quality: "18",
    deliver: "reels",
    gpu: "true",
  };
}

/**
 * Translate form values into the ordered step array the API expects.
 * No FFmpeg syntax: each entry is {op, value} drawn from the server's vocabulary.
 * Port of web/app.js buildSteps — same validation, same step order, same messages.
 */
export function buildSteps(
  form: EditorFormState,
  srtKey: string | null,
): EditStep[] {
  const steps: EditStep[] = [];

  if (form.trimPreset !== "none") {
    const start = Number(form.trimStart || 0);
    const end = Number(form.trimEnd || 0);
    if (!(end > start))
      throw new Error("Detik selesai harus lebih besar dari detik mulai.");
    if (end - start < 0.5)
      throw new Error("Potongan harus minimal 0,5 detik.");
    steps.push({ op: "trim", value: { start_s: start, end_s: end } });
  }

  if (form.aspect !== "keep") {
    steps.push({ op: "fit", value: { aspect: form.aspect, mode: form.fitMode } });
  }

  if (form.look !== "none") {
    steps.push({ op: "look", value: { preset: form.look } });
  }

  if (form.audio !== "none") {
    steps.push({ op: "audio_clean", value: { preset: form.audio } });
  }

  if (form.graphics !== "none") {
    const title = form.graphicsTitle.trim();
    if (!title)
      throw new Error("Isi teks judul, atau pilih 'Tidak ada'.");
    steps.push({
      op: "graphics",
      value: { template: form.graphics, title, start_s: 0.2, duration_s: 2.5 },
    });
  }

  if (form.captions !== "none") {
    // No .srt uploaded: the GPU worker transcribes with faster-whisper first.
    steps.push(
      srtKey
        ? { op: "captions", value: { preset: form.captions, srt_key: srtKey } }
        : { op: "captions", value: { preset: form.captions, srt_key: null, transcribe: true } },
    );
  }

  if (form.transition !== "none") {
    steps.push({ op: "transition", value: { preset: form.transition } });
  }

  if (form.speed !== "1") {
    steps.push({ op: "speed", value: { factor: Number(form.speed) } });
  }

  // Delivery is always last: the server rejects anything after it.
  steps.push({ op: "deliver", value: { preset: form.deliver, fit: "pad" } });
  return steps;
}

export interface UploadHandle {
  jobId: string | null;
  sourceKey: string | null;
  srtKey: string | null;
}

/** Mirrors the POST /api/jobs body from web/app.js. */
export function buildJobBody(form: EditorFormState, upload: UploadHandle): object {
  const steps = buildSteps(form, upload.srtKey);
  const needsUpload = form.sourceKind === "upload";
  const url = form.url.trim();
  if (!needsUpload && !url) throw new Error("Isi tautan video.");
  const source = needsUpload
    ? { kind: "upload", key: upload.sourceKey }
    : { kind: "url", url };
  return {
    // Reuse the id the presign step reserved, so the uploaded objects line up
    // with this job's prefix. The server re-checks ownership regardless.
    ...(upload.jobId ? { job_id: upload.jobId } : {}),
    source,
    steps,
    options: {
      gpu: form.gpu === "true",
      codec: "h264",
      quality: Number(form.quality),
    },
  };
}

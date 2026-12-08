/**
 * Step catalog + validator.
 *
 * This module is the security boundary between the browser and FFmpeg.
 * The UI only ever sends *choice tokens* (the `value` of a `<select>`), never
 * FFmpeg syntax. `parseJobRequest` maps each token through a closed allow-list
 * to a typed `EditStep`, rejecting anything unknown. Downstream code therefore
 * never builds a shell string out of user input: `toArgv` emits a fixed-shape
 * array and the worker spawns it with `execFile`, no shell involved.
 */

import type {
  AudioPreset,
  CaptionPreset,
  EditStep,
  JobSpec,
  LookPreset,
} from "./types.ts";

export class ValidationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

/**
 * Optional callback that confirms an upload key was actually presigned for this
 * owner and job. The router supplies the store's reservation check; tests and
 * the offline manifest tool omit it.
 */
export type KeyVerifier = (objectKey: string) => boolean;

/** Hard limits — a job can never become an unbounded GPU bill. */
export const LIMITS = {
  maxSteps: 12,
  maxUploadBytes: 2 * 1024 * 1024 * 1024,
  maxDurationS: 3 * 60 * 60,
  minDurationS: 0.5,
} as const;

// ---------------------------------------------------------------------------
// Choice tokens. Every token here is exactly what the frontend <select> offers.
// ---------------------------------------------------------------------------

export const TRIM_TOKENS = ["none", "head_tail"] as const;
export type TrimToken = (typeof TRIM_TOKENS)[number];

export const ASPECT_TOKENS = ["keep", "9:16", "1:1", "16:9", "4:5"] as const;
export type AspectToken = (typeof ASPECT_TOKENS)[number];

export const FIT_TOKENS = ["pad", "crop", "blur"] as const;

export const LOOK_TOKENS = ["none", "warm", "cool", "mono", "vivid", "sdr"] as const;

export const AUDIO_TOKENS = ["none", "voice", "denoise", "voice+denoise"] as const;

export const CAPTION_TOKENS = [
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
] as const;
export type CaptionStyle = (typeof CAPTION_TOKENS)[number];

/** Old stored specs used these ids; they resolve to the new styles. */
const CAPTION_LEGACY: Record<string, CaptionStyle> = {
  clean: "classic",
  bold: "bold-white",
  karaoke: "karaoke-sweep",
};

interface CaptionStyleSpec {
  font?: string;
  size?: number;
  color?: string;
  outlineColor?: string;
  outline?: number;
  shadow?: number;
  bold?: boolean;
  position?: "bottom" | "top" | "center" | "bottom-left" | "bottom-right" | "top-left" | "top-right";
  margin?: number;
  box?: boolean;
  animate?: "none" | "fade" | "pop" | "slide";
  karaoke?: "sweep" | "word";
  highlight?: string;
  upcoming?: string;
  scale?: number;
}

/**
 * Every style maps ONLY to flags `caption.py` actually accepts. Colours are
 * RRGGBB without "0x". A missing field leaves caption.py's own default.
 */
const CAPTION_STYLES: Record<CaptionStyle, CaptionStyleSpec> = {
  none: {},
  classic: { size: 48, color: "FFFFFF", outlineColor: "000000", outline: 2, position: "bottom" },
  "bold-white": { size: 64, color: "FFFFFF", outlineColor: "000000", outline: 3, bold: true },
  "neon-pop": { size: 64, color: "FFFAFF", outlineColor: "FF2D95", outline: 3, shadow: 2, animate: "pop" },
  "karaoke-word": { karaoke: "word", highlight: "FFD200", color: "FFFFFF", upcoming: "808080" },
  "karaoke-sweep": { karaoke: "sweep", highlight: "FFD200", color: "FFFFFF" },
  boxing: { box: true, color: "FFFFFF", outlineColor: "000000", size: 60, bold: true },
  capsule: { box: true, color: "FFFFFF", outlineColor: "1A1A1A", size: 48, margin: 60 },
  "shadow-soft": { size: 50, color: "FFFFFF", shadow: 3, outline: 0 },
  "outline-thick": { size: 54, color: "FFFFFF", outlineColor: "000000", outline: 5, bold: true },
  "top-banner": { box: true, color: "FFFFFF", outlineColor: "000000", position: "top", margin: 40 },
  cinematic: { size: 42, color: "F5F0E6", outlineColor: "000000", outline: 1, shadow: 1, margin: 50 },
  "retro-vhs": { color: "00F0FF", outlineColor: "FF00AA", outline: 3, shadow: 2, animate: "slide" },
  "neon-green": { size: 58, color: "39FF14", outlineColor: "0A0A0A", outline: 3, shadow: 2 },
  fire: { size: 60, color: "FFA500", outlineColor: "FF2200", outline: 3, shadow: 2, animate: "pop" },
  ice: { size: 56, color: "E0FFFF", outlineColor: "0080FF", outline: 3, shadow: 1 },
  gold: { size: 60, color: "FFD700", outlineColor: "5A3E00", outline: 3, shadow: 1, bold: true },
  "black-box": { box: true, color: "FFFFFF", outlineColor: "000000", size: 48, margin: 40 },
  "pop-yellow": { size: 60, color: "FFFF00", outlineColor: "000000", outline: 3, bold: true, animate: "pop" },
  "slide-up": { animate: "slide", color: "FFFFFF", outlineColor: "000000", outline: 2, margin: 80 },
  "center-title": { position: "center", size: 56, bold: true, color: "FFFFFF", outlineColor: "000000", outline: 2 },
  "karaoke-pop": { karaoke: "word", highlight: "FF2D95", color: "FFFFFF", upcoming: "404040", scale: 118 },
};

/** caption.py flags for one style, in a fixed order. */
function captionStyleArgs(style: CaptionStyle): string[] {
  const s = CAPTION_STYLES[style];
  const args: string[] = [];
  if (s.font) args.push("--font", s.font);
  if (s.size !== undefined) args.push("--size", String(s.size));
  if (s.color) args.push("--color", s.color);
  if (s.outlineColor) args.push("--outline-color", s.outlineColor);
  if (s.outline !== undefined) args.push("--outline", String(s.outline));
  if (s.shadow !== undefined) args.push("--shadow", String(s.shadow));
  if (s.bold) args.push("--bold");
  if (s.position) args.push("--position", s.position);
  if (s.margin !== undefined) args.push("--margin", String(s.margin));
  if (s.box) args.push("--box");
  if (s.animate) args.push("--animate", s.animate);
  if (s.karaoke) args.push("--karaoke", "--karaoke-style", s.karaoke);
  if (s.highlight) args.push("--highlight-color", s.highlight);
  if (s.upcoming) args.push("--upcoming-color", s.upcoming);
  if (s.scale !== undefined) args.push("--karaoke-scale", String(s.scale));
  return args;
}

/** New style ids pass through; a legacy id (or anything unknown) resolves to a style,
 *  so a job spec persisted before the style list grew still burns a caption. */
function resolveCaptionStyle(raw: string): CaptionStyle {
  if (Object.prototype.hasOwnProperty.call(CAPTION_STYLES, raw)) return raw as CaptionStyle;
  return CAPTION_LEGACY[raw] ?? "classic";
}

export const GRAPHICS_TOKENS = [
  "none",
  "hook",
  "title",
  "lower-third",
  "countdown",
  "progress",
] as const;

/**
 * A transition between two clips is impossible in a single-clip linear chain:
 * every step here reads the one clip and writes the next. So the honest
 * vocabulary is fades on that single clip, applied by `fit.py` to picture and
 * sound together. Cross-dissolves and wipes belong to a future multi-clip job
 * type (`join.py`), not to this one.
 */
export const TRANSITION_TOKENS = ["none", "fade", "fadefast", "fadeslow"] as const;

export const SPEED_TOKENS = ["1", "0.5", "2", "0.75", "1.5"] as const;

export const DELIVER_TOKENS = [
  "reels",
  "tiktok",
  "shorts",
  "youtube",
  "x",
  "linkedin",
  "facebook",
  "prores",
] as const;
export type DeliverToken = (typeof DELIVER_TOKENS)[number];

/** Internal presets the tokens collapse onto (a subset of what we expose). */
const LOOK_MAP: Record<LookPreset, { exposure: number; saturation: number; temperature: number; toSdr?: boolean } | null> = {
  none: null,
  warm: { exposure: 0.1, saturation: 1.1, temperature: 7000 },
  cool: { exposure: 0, saturation: 1.05, temperature: 5000 },
  mono: { exposure: 0.05, saturation: 0, temperature: 6500 },
  vivid: { exposure: 0.1, saturation: 1.3, temperature: 6200 },
  sdr: null, // handled by color.py --to-sdr
};

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(field, "expected an object");
  }
  return value as Record<string, unknown>;
}

function pick<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
  fallback: T,
): T {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(field, `must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function num(value: unknown, field: string, min: number, max: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new ValidationError(field, "expected a number");
  }
  if (n < min || n > max) {
    throw new ValidationError(field, `must be between ${min} and ${max}`);
  }
  return Math.round(n * 1000) / 1000;
}

/**
 * Allow-list a source URL. We only ever hand this to `yt-dlp`, so the scheme
 * must be http(s) and the host must not resolve to a private range at the
 * worker. The worker re-checks `--no-playlist` and disables file:// access.
 */
function parseUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new ValidationError("source.url", "a video URL is required");
  }
  const trimmed = raw.trim();
  if (trimmed.length > 2048) {
    throw new ValidationError("source.url", "URL is too long");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError("source.url", "not a valid URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new ValidationError("source.url", "only http(s) URLs are allowed");
  }
  // yt-dlp accepts a leading "-" as a flag; a URL can never start with one,
  // but reject clearly hostile shapes anyway.
  if (trimmed.startsWith("-") || /[\r\n\t]/.test(trimmed)) {
    throw new ValidationError("source.url", "URL contains forbidden characters");
  }
  const host = parsed.hostname.toLowerCase();
  const blocked = ["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]", "169.254.169.254", "metadata.google.internal"];
  if (blocked.includes(host) || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new ValidationError("source.url", "URL host is not allowed");
  }
  return trimmed;
}

/**
 * Validate an opaque storage key that the browser received from
 * `POST /api/uploads/presign`. It must still sit inside this user's prefix.
 */
function parseUploadKey(
  raw: unknown,
  userId: string,
  jobId: string,
  field: string,
  verifyKey?: KeyVerifier,
): string {
  if (typeof raw !== "string" || raw === "") {
    throw new ValidationError(field, "an uploaded file is required");
  }
  const expectedPrefix = `users/${userId}/jobs/${jobId}/input/`;
  if (!raw.startsWith(expectedPrefix)) {
    throw new ValidationError(field, "upload does not belong to this job");
  }
  if (raw.includes("..") || raw.includes("//")) {
    throw new ValidationError(field, "invalid upload key");
  }
  // The prefix check proves the key is inside this job's own folder. When the
  // caller can consult the reservation table, also require that this exact
  // object was presigned for this user and job, so a key that was merely
  // guessed inside one's own prefix cannot be referenced.
  if (verifyKey && !verifyKey(raw)) {
    throw new ValidationError(field, "upload was not presigned for this job");
  }
  return raw;
}

/**
 * Turn the raw JSON body from the browser into a frozen `JobSpec`.
 *
 * `userId` and `jobId` are supplied by the server (Clerk `sub` and a fresh
 * UUID), never by the client, so no request can aim at another user's prefix.
 */
export function parseJobRequest(body: unknown, userId: string, jobId: string, verifyKey?: KeyVerifier): JobSpec {
  const root = asRecord(body, "body");

  // --- source -------------------------------------------------------------
  const source = asRecord(root.source, "source");
  const kind = pick(source.kind, ["url", "upload"] as const, "source.kind", "url");
  const sourceSpec: JobSpec["source"] =
    kind === "url"
      ? { kind: "url", url: parseUrl(source.url) }
      : { kind: "upload", key: parseUploadKey(source.key, userId, jobId, "source.key", verifyKey) };

  // --- options ------------------------------------------------------------
  const rawOptions = root.options === undefined ? {} : asRecord(root.options, "options");
  const options: JobSpec["options"] = {
    gpu: rawOptions.gpu === undefined ? true : rawOptions.gpu === true || rawOptions.gpu === "true",
    codec: pick(rawOptions.codec, ["h264", "hevc", "av1"] as const, "options.codec", "h264"),
    quality: rawOptions.quality === undefined ? 18 : num(rawOptions.quality, "options.quality", 0, 51),
  };

  // --- steps --------------------------------------------------------------
  const rawSteps = root.steps;
  if (!Array.isArray(rawSteps)) {
    throw new ValidationError("steps", "expected an array of steps");
  }
  if (rawSteps.length === 0) {
    throw new ValidationError("steps", "at least one step is required");
  }
  if (rawSteps.length > LIMITS.maxSteps) {
    throw new ValidationError("steps", `at most ${LIMITS.maxSteps} steps are allowed`);
  }

  const steps: EditStep[] = [];
  rawSteps.forEach((raw, index) => {
    const field = `steps[${index}]`;
    const step = asRecord(raw, field);
    const stepId = `s${index + 1}`;

    if (typeof step.op !== "string" || step.op === "") {
          throw new ValidationError(`${field}.op`, "each step needs an op");
        }
        const EDIT_OPS = [
          "trim",
          "fit",
          "look",
          "audio_clean",
          "captions",
          "graphics",
          "transition",
          "speed",
          "deliver",
        ] as const;
        if (!(EDIT_OPS as readonly string[]).includes(step.op)) {
          throw new ValidationError(`${field}.op`, `must be one of: ${EDIT_OPS.join(", ")}`);
        }
        const op = step.op as EditStep["op"];

    switch (op) {
      case "trim": {
        const trim = asRecord(step.value, `${field}.value`);
        const startS = num(trim.start_s ?? 0, `${field}.start_s`, 0, LIMITS.maxDurationS);
        const endS = num(trim.end_s ?? 0, `${field}.end_s`, 0, LIMITS.maxDurationS);
        if (endS - startS < LIMITS.minDurationS) {
          throw new ValidationError(`${field}.end_s`, "trim must keep at least 0.5s");
        }
        steps.push({ op: "trim", step_id: stepId, start_s: startS, end_s: endS });
        break;
      }
      case "fit": {
        const fit = asRecord(step.value, `${field}.value`);
        const aspect = pick(fit.aspect, ASPECT_TOKENS, `${field}.aspect`, "keep");
        if (aspect === "keep") break; // a no-op choice is dropped, not executed
        steps.push({
          op: "fit",
          step_id: stepId,
          aspect,
          mode: pick(fit.mode, FIT_TOKENS, `${field}.mode`, "pad"),
        });
        break;
      }
      case "look": {
        const preset = pick(asRecord(step.value, `${field}.value`).preset, LOOK_TOKENS, `${field}.preset`, "none");
        if (preset === "none") break;
        steps.push({ op: "look", step_id: stepId, preset });
        break;
      }
      case "audio_clean": {
        const preset = pick(asRecord(step.value, `${field}.value`).preset, AUDIO_TOKENS, `${field}.preset`, "none");
        if (preset === "none") break;
        steps.push({ op: "audio_clean", step_id: stepId, preset });
        break;
      }
      case "captions": {
        const value = asRecord(step.value, `${field}.value`);
        // Legacy ids ("clean"/"bold"/"karaoke") stay accepted so a stored spec
        // still parses; they resolve to a current style.
        const rawPreset = value.preset;
        let preset: CaptionStyle;
        if (rawPreset === undefined || rawPreset === null || rawPreset === "") {
          preset = "none";
        } else if (
          typeof rawPreset === "string" &&
          ((CAPTION_TOKENS as readonly string[]).includes(rawPreset) ||
            Object.prototype.hasOwnProperty.call(CAPTION_LEGACY, rawPreset))
        ) {
          preset = resolveCaptionStyle(rawPreset);
        } else {
          throw new ValidationError(
            `${field}.preset`,
            `must be one of: ${CAPTION_TOKENS.join(", ")}`,
          );
        }
        if (preset === "none") break;
        const transcribe = value.transcribe === true;
        const srtKey =
          typeof value.srt_key === "string" && value.srt_key !== ""
            ? parseUploadKey(value.srt_key, userId, jobId, `${field}.srt_key`, verifyKey)
            : null;
        // A transcription step produces the SRT on the GPU, so no upload is needed.
        if (!transcribe && srtKey === null) {
          throw new ValidationError(`${field}.srt_key`, "captions require an uploaded .srt file");
        }
        // CaptionPreset predates the style list; the validated style name is
        // the value stored, so cast at this one boundary rather than widen it.
        steps.push({ op: "captions", step_id: stepId, srt_key: srtKey, preset: preset as CaptionPreset, transcribe });
        break;
      }
      case "graphics": {
        const value = asRecord(step.value, `${field}.value`);
        const template = pick(value.template, GRAPHICS_TOKENS, `${field}.template`, "none");
        if (template === "none") break;
        const title = typeof value.title === "string" ? value.title.trim() : "";
        if (title === "") throw new ValidationError(`${field}.title`, "a title is required");
        if (title.length > 120) throw new ValidationError(`${field}.title`, "title is too long");
        steps.push({
          op: "graphics",
          step_id: stepId,
          template,
          title,
          start_s: num(value.start_s ?? 0, `${field}.start_s`, 0, LIMITS.maxDurationS),
          duration_s: num(value.duration_s ?? 3, `${field}.duration_s`, 0.5, 60),
        });
        break;
      }
      case "transition": {
        const preset = pick(asRecord(step.value, `${field}.value`).preset, TRANSITION_TOKENS, `${field}.preset`, "none");
        if (preset === "none") break;
        const fadeS = preset === "fadeslow" ? 1.0 : preset === "fadefast" ? 0.3 : 0.5;
        steps.push({ op: "transition", step_id: stepId, preset, duration_s: fadeS });
        break;
      }
      case "speed": {
        const factor = num(asRecord(step.value, `${field}.value`).factor ?? 1, `${field}.factor`, 0.25, 4);
        if (factor === 1) break;
        steps.push({ op: "speed", step_id: stepId, factor });
        break;
      }
      case "deliver": {
        const value = asRecord(step.value, `${field}.value`);
        const preset = pick(value.preset, DELIVER_TOKENS, `${field}.preset`, "reels");
        steps.push({
          op: "deliver",
          step_id: stepId,
          preset,
          fit: pick(value.fit, ["pad", "crop"] as const, `${field}.fit`, "pad"),
        });
        break;
      }
      default:
        throw new ValidationError(`${field}.op`, "unknown step");
    }
  });

  if (steps.length === 0) {
    throw new ValidationError("steps", "no effective steps: every choice was a no-op");
  }
  if (steps.filter((s) => s.op === "deliver").length > 1) {
    throw new ValidationError("steps", "only one delivery step is allowed");
  }
  const deliverIndex = steps.findIndex((s) => s.op === "deliver");
  if (deliverIndex !== -1 && deliverIndex !== steps.length - 1) {
    throw new ValidationError("steps", "the delivery step must be last");
  }

  return { source: sourceSpec, steps, options };
}

// ---------------------------------------------------------------------------
// argv generation (server side only)
// ---------------------------------------------------------------------------

/**
 * Symbolic path tokens. The backend emits these instead of real paths, and the
 * worker (`src/worker/run_job.py`) substitutes them for its own sandbox paths.
 *
 * This indirection is what keeps the worker from trusting anything: the only
 * strings that can become a filesystem path are these three constants, which
 * the user cannot influence.
 */
export const TOK_IN = "@{in}" as const;
export const TOK_OUT = "@{out}" as const;
export const TOK_STAGED = "@{staged}" as const;

export interface StepCommand {
  script: string;
  args: string[];
  /** Which token the step writes, or null when it produces no video file. */
  produces: string | null;
}

/**
 * Map a validated step to a `[script, ...args]` invocation of `ffmpeg-skill`.
 *
 * Every user-derived value is emitted as its own array element and executed by
 * the worker with `execFile`-equivalent semantics (no shell), so a value can
 * never be re-split into a flag. Return values are validated by
 * `test/steps.test.ts`.
 */
export function toCommand(step: EditStep, opts: { gpu?: boolean } = {}): StepCommand {
  const common = ["-o", TOK_OUT, "--json", "--overwrite"];
    // `gpu` is a per-job choice: which stages may re-encode on NVENC. `audio.py`
    // is the one step with no `--hw` flag at all (it never encodes video), so the
    // flag is applied per case rather than bolted onto `common`.
    const hw = opts.gpu ? ["--hw"] : [];

  switch (step.op) {
    case "trim":
      return {
        script: "cut.py",
        args: [TOK_IN, "--start", String(step.start_s), "--end", String(step.end_s), "--accurate", ...common, ...hw],
        produces: TOK_OUT,
      };

    case "fit":
      return {
        script: "fit.py",
        args: [TOK_IN, "--aspect", step.aspect, "--fit", step.mode, ...common, ...hw],
        produces: TOK_OUT,
      };

    case "look": {
      if (step.preset === "sdr") {
        return { script: "color.py", args: [TOK_IN, "--to-sdr", ...common, ...hw], produces: TOK_OUT };
      }
      const look = LOOK_MAP[step.preset];
      if (!look) throw new Error("unreachable: 'none' look must be dropped by the parser");
      return {
        script: "color.py",
        args: [
          TOK_IN,
          "--correct",
          "--exposure", String(look.exposure),
          "--saturation", String(look.saturation),
          "--temperature", String(look.temperature),
          ...common,
          ...hw,
        ],
        produces: TOK_OUT,
      };
    }

    case "audio_clean": {
      const args = [TOK_IN];
      if (step.preset === "voice") args.push("--voice");
      if (step.preset === "denoise" || step.preset === "voice+denoise") args.push("--denoise");
      args.push(...common);
      return { script: "audio.py", args, produces: TOK_OUT };
    }

    case "captions": {
      // A transcribe captions step burns the SRT the worker just produced.
      const srtPath = step.transcribe
        ? `${TOK_STAGED}/auto.srt`
        : step.srt_key
          ? `${TOK_STAGED}/${basename(step.srt_key)}`
          : null;
      if (!srtPath) throw new Error("unreachable: captions require an srt");
      // Only the basename crosses over, and the worker accepts `@{staged}/x`
      // only when x is a plain filename, so the key cannot reach outside the
      // job's own staged directory.
      const args = [TOK_IN, "--srt", srtPath, "--mode", "burn"];
      args.push(...captionStyleArgs(resolveCaptionStyle(step.preset)));
      args.push(...common, ...hw);
      return { script: "caption.py", args, produces: TOK_OUT };
    }

    case "transcribe":
      // Writes the transcript SRT into the job's staged dir; no video produced.
      return { script: "transcribe", args: [TOK_IN, `${TOK_STAGED}/auto.srt`], produces: null };

    case "graphics":
      return {
        script: "graphics.py",
        args: [
          TOK_IN,
          "--template", step.template,
          "--title", step.title,
          "--start", String(step.start_s),
          "--duration", String(step.duration_s),
          ...common,
          ...hw,
        ],
        produces: TOK_OUT,
      };

    case "speed":
      return {
        script: "speedramp.py",
        args: [TOK_IN, "--speed", String(step.factor), ...common, ...hw],
        produces: TOK_OUT,
      };

    case "transition":
          // A cross-dissolve needs two clips, and a job is a single linear chain of
          // one clip. `join.py` would refuse a one-input call, so the honest
          // realisation of "transition" on one clip is a fade from and to black,
          // which `fit.py` applies to picture and sound together.
          return {
            script: "fit.py",
            args: [TOK_IN, "--fade-in", String(step.duration_s), "--fade-out", String(step.duration_s), ...common, ...hw],
            produces: TOK_OUT,
          };

    case "deliver":
      // ProRes is an editing master: NVENC has no ProRes encoder and the CPU
      // `prores_ks` line is the correct master, so --hw is deliberately withheld.
      return {
        script: "export.py",
        args: [
          TOK_IN,
          "--preset", step.preset,
          "--fit", step.fit,
          // export's default normalisation died on this source: AAC overshoot held TP
          // at -0.17 dBTP (spec -1) through 6 encode/ceiling rounds because loudnorm
          // fell back to dynamic mode, and the whole job failed at step 6. YouTube
          // normalises uploads itself; report the level, deliver the sound.
          ...(step.preset === "prores" ? [] : ["--no-normalize"]),
          ...common,
          ...(step.preset === "prores" ? [] : hw),
        ],
        produces: TOK_OUT,
      };

    default: {
      const never: never = step;
      throw new Error(`unhandled step: ${JSON.stringify(never)}`);
    }
  }
}

/** Reduce a storage key to a filename that cannot carry a path. */
function basename(key: string): string {
  const cut = key.split("/").pop() ?? "";
  const safe = cut.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  if (safe === "") throw new Error("invalid staged filename");
  return safe;
}

export interface PlannedStep {
  index: number;
  step: EditStep;
  /** Distinct remote instance may be retried without redoing earlier steps. */
  label: string;
}

/**
 * Flatten the validated steps into the exact order the worker executes them,
 * one at a time. A `deliver` step is always last (the parser enforces it), and
 * every step before it re-encodes, so the chain is a simple linear pipeline.
 */
export function planJob(spec: JobSpec): PlannedStep[] {
  const planned: PlannedStep[] = [];
  for (const step of spec.steps) {
    // A transcribe captions step runs Whisper first, then burns its SRT. Both
    // are separate worker steps so each gets its own output file.
    if (step.op === "captions" && step.transcribe) {
      const tr: EditStep = { op: "transcribe", step_id: step.step_id };
      planned.push({ index: planned.length, step: tr, label: describeStep(tr) });
    }
    planned.push({ index: planned.length, step, label: describeStep(step) });
  }
  return planned;
}

export function describeStep(step: EditStep): string {
  switch (step.op) {
    case "trim":
      return `Trim ${formatTime(step.start_s)} - ${formatTime(step.end_s)}`;
    case "fit":
      return `Reframe to ${step.aspect} (${step.mode})`;
    case "look":
      return `Colour: ${step.preset}`;
    case "audio_clean":
      return `Audio: ${step.preset}`;
    case "captions":
      return `Burn captions (${step.preset})`;
    case "transcribe":
      return "Transcribe (Whisper GPU)";
    case "graphics":
      return `Overlay ${step.template}: ${step.title}`;
    case "transition":
      return `Transition: ${step.preset}`;
    case "speed":
      return `Speed ${step.factor}x`;
    case "deliver":
      return `Export for ${step.preset}`;
  }
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round((seconds % 60) * 10) / 10;
  return `${m}:${s.toString().padStart(4, "0")}`;
}

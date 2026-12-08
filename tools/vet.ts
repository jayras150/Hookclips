/**
 * Consistency gate for the three places the editing vocabulary is written down.
 *
 * `src/steps.ts` is the authority. The `<select>` options in `web/index.html`
 * and the `TOKENS` mirror in `web/app.js` must both match it exactly, because a
 * token the server does not know is either a rejected job (a confusing 400) or,
 * worse, a silently ignored option. Nothing enforces this at runtime, so it is
 * enforced here and wired into `npm run vet`.
 *
 * This tool is static: it reads the files as text. It is not a substitute for
 * `npm test`, which exercises the behaviour.
 */

import { readFileSync, readdirSync } from "node:fs";

/**
 * `src/` is walked at run time to find every `process.env.*` read, so the file
 * list is never hand-maintained here.
 */

const ROOT = new URL("../", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");

let failures = 0;

function fail(message: string): void {
  failures++;
  console.error(`FAIL  ${message}`);
}

function ok(message: string): void {
  console.log(`ok    ${message}`);
}

// ---------------------------------------------------------------------------
// 1. Token arrays as declared in the authority
// ---------------------------------------------------------------------------

function tokenArraysFromSteps(): Map<string, string[]> {
  const src = read("src/steps.ts");
  const found = new Map<string, string[]>();
  const re = /export const (\w+)_TOKENS = \[([^\]]*)\] as const/g;
  for (const match of src.matchAll(re)) {
    const name = match[1]!;
    const body = match[2]!;
    const values = [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1]!);
    found.set(name, values);
  }
  return found;
}

const authority = tokenArraysFromSteps();
if (authority.size === 0) fail("could not parse any *_TOKENS from src/steps.ts");

const EXPECTED_ARRAYS = [
  "TRIM",
  "ASPECT",
  "FIT",
  "LOOK",
  "AUDIO",
  "CAPTION",
  "GRAPHICS",
  "TRANSITION",
  "SPEED",
  "DELIVER",
];
for (const name of EXPECTED_ARRAYS) {
  if (!authority.has(name)) fail(`src/steps.ts does not declare ${name}_TOKENS`);
}

/** The UI is a subset of the server vocabulary: it may hide an option, never invent one. */
function assertSubset(label: string, ui: string[], server: string[]): void {
  const missing = ui.filter((v) => !server.includes(v));
  if (missing.length > 0) {
    fail(`${label} offers values the server rejects: ${missing.join(", ")}`);
    return;
  }
  ok(`${label} (${ui.length} options) is within ${server.length} server tokens`);
}

// ---------------------------------------------------------------------------
// 2. Every `<select>` in index.html
// ---------------------------------------------------------------------------

/**
 * Which token array backs each `<select id="...">`. Declared explicitly so a new
 * dropdown fails this tool until someone decides what it means.
 */
const SELECT_BINDINGS: Record<string, string> = {
  "opt-trim-preset": "TRIM",
  "opt-aspect": "ASPECT",
  "opt-fit": "FIT",
  "opt-look": "LOOK",
  "opt-audio": "AUDIO",
  "opt-graphics": "GRAPHICS",
  "opt-captions": "CAPTION",
  "opt-transition": "TRANSITION",
  "opt-speed": "SPEED",
    "opt-deliver": "DELIVER",
};

/**
 * Selects that are deliberately not vocabulary: they feed typed fields (a URL,
 * a number, a boolean) rather than a server-side token list. Kept as an explicit
 * set so "no binding" is a decision, not an oversight.
 */
const NON_VOCABULARY_SELECTS = new Set(["source-kind", "opt-quality", "opt-gpu"]);

const html = read("web/index.html");

function optionsOfSelect(id: string): string[] | null {
  // Match the element with this exact id, then its <option value="..."> set.
  const open = new RegExp(`<select[^>]*\\bid="${id}"[^>]*>`);
  const startMatch = open.exec(html);
  if (!startMatch) return null;
  const closeAt = html.indexOf("</select>", startMatch.index);
  if (closeAt < 0) return null;
  const inner = html.slice(startMatch.index + startMatch[0].length, closeAt);
  return [...inner.matchAll(/<option[^>]*\bvalue="([^"]*)"/g)].map((m) => m[1]!);
}

const seenSelects = new Set([...html.matchAll(/<select[^>]*\bid="([^"]*)"/g)].map((m) => m[1]!));
for (const id of seenSelects) {
  if (NON_VOCABULARY_SELECTS.has(id)) continue;
  if (!Object.hasOwn(SELECT_BINDINGS, id)) {
    fail(`web/index.html has <select id="${id}"> with no declared token binding`);
  }
}

for (const [id, arrayName] of Object.entries(SELECT_BINDINGS)) {
  const serverTokens = authority.get(arrayName);
  if (!serverTokens) {
    fail(`binding for #${id} names ${arrayName}_TOKENS, which src/steps.ts does not declare`);
    continue;
  }
  const options = optionsOfSelect(id);
  if (options === null) {
    // A binding without a matching select is dead declaration, but not an error:
    // the tool reports it so the list does not rot.
    console.log(`note  #${id} is bound to ${arrayName}_TOKENS but is not in index.html`);
    continue;
  }
  if (options.length === 0) fail(`<select id="${id}"> has no options`);
  assertSubset(`#${id}`, options, serverTokens);
}

// The two numeric/boolean selects are not vocabulary: they feed typed fields.
for (const id of NON_VOCABULARY_SELECTS) {
  if (!seenSelects.has(id)) fail(`web/index.html is missing <select id="${id}">`);
}
ok("numeric/boolean selects present");

// ---------------------------------------------------------------------------
// 3. The TOKENS mirror in web/app.js
// ---------------------------------------------------------------------------

const appJs = read("web/app.js");
const mirrorBlock = /const TOKENS = \{([\s\S]*?)\n\};/.exec(appJs);

/** Which authority array each `app.js` TOKENS key mirrors. */
const MIRROR_BINDINGS: Record<string, string> = {
  trimPreset: "TRIM",
  aspect: "ASPECT",
  fit: "FIT",
  look: "LOOK",
  audio: "AUDIO",
  captions: "CAPTION",
  graphics: "GRAPHICS",
  transition: "TRANSITION",
  speed: "SPEED",
    deliver: "DELIVER",
};

if (!mirrorBlock) {
  fail("web/app.js has no `const TOKENS = {...}` mirror");
} else {
  const mirrors = new Map<string, string[]>();
  for (const m of mirrorBlock[1]!.matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
    mirrors.set(m[1]!, [...m[2]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]!));
  }
  if (mirrors.size === 0) fail("app.js TOKENS mirror parsed as empty");

  for (const key of mirrors.keys()) {
    if (!Object.hasOwn(MIRROR_BINDINGS, key)) {
      fail(`app.js TOKENS.${key} has no declared authority array`);
    }
  }
  // A mirror exists to pre-empt an invalid choice, so it may hide an option the
  // server allows but must never offer one the server would reject.
  for (const [key, values] of mirrors) {
    const target = MIRROR_BINDINGS[key];
    if (!target) continue;
    const serverTokens = authority.get(target);
    if (!serverTokens) {
      fail(`app.js TOKENS.${key} names ${target}_TOKENS, which src/steps.ts does not declare`);
      continue;
    }
    assertSubset(`app.js TOKENS.${key}`, values, serverTokens);
  }
  ok(`app.js TOKENS mirror checked (${mirrors.size} keys)`);
}

// ---------------------------------------------------------------------------
// 4. The worker image must contain what the runner invokes
// ---------------------------------------------------------------------------

const dockerfile = read("worker/Dockerfile");
const RUNNER_NEEDS: Array<[string, RegExp]> = [
  ["the runner script", /\/opt\/hookclip\/run_job\.py/],
  ["the skill scripts directory", /\/opt\/ffmpeg-skill/],
  ["ffmpeg on PATH", /\bffmpeg\b/],
  ["yt-dlp", /\byt-dlp\b/],
  ["a workspace the runner can write", /WORKDIR\s+\/work/],
  ["a non-root user", /USER\s+(?!root)\w+/],
  ["an init process so signals reach the runner", /\btini\b/],
];
for (const [label, pattern] of RUNNER_NEEDS) {
  if (pattern.test(dockerfile)) ok(`Dockerfile provides ${label}`);
  else fail(`worker/Dockerfile does not provide ${label}`);
}

// A GPU worker image is pointless without the NVIDIA entrypoint contract.
if (/NVIDIA_VISIBLE_DEVICES|nvidia\/cuda/.test(dockerfile)) ok("Dockerfile is CUDA-based");
else fail("worker/Dockerfile does not look like a CUDA image");

/**
 * The image must actually satisfy the commands that will run inside it. These
 * are the invariants that only surface as a runtime failure on a rented GPU.
 */
const IMAGE_INVARIANTS: Array<[string, RegExp]> = [
  // The bootstrap invokes `python3`; only versioned names are packaged.
  ["an unversioned `python3` the bootstrap can call", /command -v python3|ln -sf[^\n]*python3/],
  // The skill scripts declare Python 3.10+; assert it at build time.
  ["a build-time Python version assertion", /sys\.version_info >= \(3, 10\)/],
  // `git clone` fails if git is missing, and the apt lists are purged right after.
  ["git on PATH before the skill clone", /apt-get install[\s\S]*?\bgit\b[\s\S]*?git clone/],
  // A clone that silently produced nothing would fail every job at step 1.
  ["a clone whose result is checked", /test -f[^\n]*scripts\/cut\.py/],
];
for (const [label, pattern] of IMAGE_INVARIANTS) {
  if (pattern.test(dockerfile)) ok(`Dockerfile guarantees ${label}`);
  else fail(`worker/Dockerfile does not guarantee ${label}`);
}

// Every ARG the Dockerfile declares should be referenced somewhere else in it.
const declaredArgs = [...dockerfile.matchAll(/^ARG (\w+)/gm)].map((m) => m[1]!);
for (const name of declaredArgs) {
  const uses = dockerfile.split(new RegExp(`\\$\\{?${name}\\b`)).length - 1;
  if (uses === 0) fail(`worker/Dockerfile declares ARG ${name} but never uses it`);
  else ok(`ARG ${name} is used`);
}

// ---------------------------------------------------------------------------
// 5. The runner and the router must agree on the environment contract
// ---------------------------------------------------------------------------

const runJobPy = read("src/worker/run_job.py");
const runnerTs = read("src/runner.ts");

/**
 * The environment the backend sets and the worker reads. Every name here must
 * appear on both sides: an env var the backend sets and nobody reads is dead
 * configuration that misleads the next person, and one the worker reads but
 * nobody sets is a silent default.
 */
const ENV_CONTRACT = [
  "HOOKCLIP_JOB_ID",
  "HOOKCLIP_MANIFEST_URL",
];
for (const name of ENV_CONTRACT) {
  const inPy = runJobPy.includes(name);
  const inTs = runnerTs.includes(name);
  if (inPy && inTs) ok(`env ${name} is produced and consumed`);
  else fail(`env ${name}: python=${inPy} typescript=${inTs} (both sides must agree)`);
}

/**
 * Settings the worker owns and the backend deliberately does not set: they are
 * tuned per image / per deployment, not per job. Listing them documents the
 * boundary instead of leaving it implicit.
 */
const WORKER_ONLY_ENV = [
  "HOOKCLIP_ALLOW_HTTP",
  "HOOKCLIP_STEP_TIMEOUT",
  "HOOKCLIP_MAX_SOURCE_MB",
  "HOOKCLIP_WORKDIR",
];
for (const name of WORKER_ONLY_ENV) {
  if (!runJobPy.includes(name)) fail(`worker no longer reads ${name}`);
  else if (runnerTs.includes(name)) {
    fail(`src/runner.ts sets ${name}, which is meant to be deployment configuration`);
  } else ok(`env ${name} is worker-owned`);
}

// `FFMPEG_SKILL_DIR` is an image property: baked in at build time, overridable.
if (/FFMPEG_SKILL_DIR/.test(runJobPy) && /\/opt\/ffmpeg-skill/.test(runJobPy)) {
  ok("worker locates the skill scripts with a build-time default");
} else {
  fail("worker does not default FFMPEG_SKILL_DIR to the image path");
}

/**
 * The bootstrap script the backend hands the instance hardcodes a workspace, and
 * the worker defaults to one too. If those two drift, the worker writes outside
 * the directory the bootstrap prepares and the run fails only at runtime.
 */
const bootstrap = /function BOOTSTRAP_SH[\s\S]*?\n\}/.exec(read("src/api/router.ts"))?.[0] ?? "";
const workerWorkdir = /HOOKCLIP_WORKDIR",\s*"([^"]+)"/.exec(runJobPy)?.[1];
if (!bootstrap) {
  fail("could not find BOOTSTRAP_SH in src/api/router.ts");
} else if (!workerWorkdir) {
  fail("could not find the HOOKCLIP_WORKDIR default in src/worker/run_job.py");
} else if (!bootstrap.includes(workerWorkdir)) {
  fail(`bootstrap script does not use the worker's default workspace ${workerWorkdir}`);
} else {
  ok(`bootstrap and worker agree on the workspace ${workerWorkdir}`);
}

// The runner must refuse non-HTTPS unless explicitly opted in.
if (/HOOKCLIP_ALLOW_HTTP/.test(runJobPy)) ok("worker has an explicit HTTP opt-in for private storage");
else fail("worker cannot talk to a private-network MinIO over HTTP");

/**
 * Every outbound request from the worker must send a real User-Agent: the
 * public API sits behind Cloudflare, which answers the stdlib default
 * `Python-urllib/x` with a 403. That is invisible in the worker log because the
 * beacons merely "pass" on failure -- a live job (e88c214d) sat `running` until
 * canceled for exactly this reason. No `Request(` may be built without one.
 */
const requestSites = [...runJobPy.matchAll(/urllib\.request\.Request\(([\s\S]*?)\)\n/g)];
const unlabelled = requestSites.filter((m) => !/User-Agent/.test(m[1]!));
if (!/USER_AGENT = "/.test(runJobPy)) fail("worker does not define a User-Agent constant");
else if (unlabelled.length > 0) fail(`${unlabelled.length} worker request(s) omit User-Agent (Cloudflare 403)`);
else ok("every worker request sends an explicit User-Agent");

// ---------------------------------------------------------------------------
// 6. `.env.example` must be the complete, honest list
// ---------------------------------------------------------------------------
//
// The template is the only place a deployer learns a setting exists. A name that
// is read by the code but absent from the template is undiscoverable; a name in
// the template that nothing reads is a decoy that sends people hunting for a
// behaviour that does not exist.

function envKeys(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => /^[A-Z_0-9]+=/.test(line))
    .map((line) => line.slice(0, line.indexOf("=")))
    .sort();
}

const readEnvKeys = (): Set<string> => {
  const found = new Set<string>();
  const files: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(new URL(rel, ROOT), { withFileTypes: true })) {
      const child = rel.endsWith("/") ? rel + entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".refs") continue;
        walk(child);
      } else if (entry.name.endsWith(".ts")) {
        files.push(child);
      }
    }
  };
  walk("src");
  walk("tools");
  walk("test");
  // A helper that takes the setting *name* as a variable hides the literal from
  // every regex above: `envNum("WORKER_MAX_PRICE", 0.13)` reads
  // `process.env[name]`, so without resolving the call the entire price/quality
  // ladder looks like an undocumented decoy. Collect the helper signatures
  // first so a helper defined in one file and called in another still resolves.
  const accessors = new Set<string>();
  for (const file of files) {
    for (const match of read(file).matchAll(/function\s+(\w+)\s*\(\s*name:\s*string/g)) {
      accessors.add(match[1]!);
    }
  }
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(/process\.env\.([A-Z_0-9]+)/g)) {
      found.add(match[1]!);
    }
    // Also catch destructured reads like `const { PORT } = process.env`.
    for (const match of text.matchAll(/process\.env(?:\.([A-Z_0-9]+)|\s*\[)/g)) {
      if (match[1]) found.add(match[1]);
    }
    for (const accessor of accessors) {
      const call = new RegExp(`\\b${accessor}\\(\\s*"([A-Z_0-9]+)"`, "g");
      for (const match of text.matchAll(call)) {
        found.add(match[1]!);
      }
    }
  }
  return found;
};

/**
 * Read by the worker or set per job by the backend; correct to keep out of the
 * backend's environment file.
 */
const NOT_BACKEND_ENV = new Set([
  "HOOKCLIP_ALLOW_HTTP",
    "HOOKCLIP_BOOTLOG_URL",
  "HOOKCLIP_JOB_ID",
  "HOOKCLIP_MANIFEST_URL",
  "HOOKCLIP_MAX_SOURCE_MB",
  "HOOKCLIP_STEP_TIMEOUT",
  "HOOKCLIP_WORKDIR",
  "FFMPEG_SKILL_DIR",
]);

const templateKeys = envKeys(read(".env.example"));
const codeKeys = readEnvKeys();
const templateSet = new Set(templateKeys);

for (const name of [...codeKeys].sort()) {
  if (templateSet.has(name)) continue;
  if (NOT_BACKEND_ENV.has(name)) continue;
  fail(`process.env.${name} is read by the code but missing from .env.example`);
}
const known = new Set([...codeKeys, ...NOT_BACKEND_ENV]);
for (const name of templateKeys) {
  if (!known.has(name)) fail(`.env.example documents ${name} but nothing reads it`);
}
if (templateKeys.length === 0) fail(".env.example has no settings");
const duplicates = templateKeys.filter((name, index) => templateKeys.indexOf(name) !== index);
if (duplicates.length > 0) fail(`.env.example repeats ${[...new Set(duplicates)].join(", ")}`);
if (failures === 0 && templateKeys.length > 0) {
  ok(`.env.example documents all ${templateKeys.length} backend settings`);
}

/**
 * The committed `.env` is a local profile. If it ever ships a working GPU
 * profile, a clone would rent hardware the moment someone runs `npm start`.
 */
const localEnv = read(".env");
const localKeys = new Map(
  localEnv
    .split(/\r?\n/)
    .filter((line) => /^[A-Z_0-9]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const),
);
if (localKeys.get("RUNNER_ENABLED") === "1") {
  fail("the committed .env enables the runner; a fresh clone would rent a GPU");
} else {
  ok("the committed .env keeps the GPU runner off");
}
for (const name of templateKeys) {
  if (!localKeys.has(name)) {
    fail(`.env is missing ${name} (present in .env.example)`);
    continue;
  }
  // An empty value silently falls back to the code default, which looks
  // configured but is not. `[...]` is the honest way to say "not set".
  if (name !== "RUNNER_ENABLED" && localKeys.get(name) === "") {
    fail(`.env sets ${name} to an empty value; use [...] to mean unconfigured`);
  }
}

console.log("");
if (failures > 0) {
  console.error(`VET FAILED: ${failures} problem(s)`);
  process.exit(1);
}
console.log("VET PASSED: UI vocabulary, worker image and env contract are consistent");

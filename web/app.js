/**
 * HookClip browser client.
 *
 * The UI deliberately contains one `<select>` per editing decision and a small
 * set of buttons. It never offers a free-text FFmpeg field: the browser can only
 * ever send a token the server already allow-lists, which is what makes the
 * "one `<select>` -> one validated step" mapping honest.
 *
 * Trust boundary: everything here is untrusted. The server re-validates every
 * token, derives `user_id` from the Clerk session, and generates `job_id`
 * itself. Nothing in this file can influence either.
 */

const API = "";  // same origin

/** Mirrors src/steps.ts exactly. A drift here is caught by tools/vet.ts. */
const TOKENS = {
  aspect: ["keep", "9:16", "1:1", "16:9", "4:5"],
  fit: ["pad", "crop", "blur"],
  look: ["none", "warm", "cool", "mono", "vivid", "sdr"],
  audio: ["none", "voice", "denoise", "voice+denoise"],
  captions: ["none", "classic", "bold-white", "neon-pop", "karaoke-word", "karaoke-sweep", "boxing", "capsule", "shadow-soft", "outline-thick", "top-banner", "cinematic", "retro-vhs", "neon-green", "fire", "ice", "gold", "black-box", "pop-yellow", "slide-up", "center-title", "karaoke-pop"],
  graphics: ["none", "hook", "title", "lower-third", "countdown", "progress"],
  transition: ["none", "fade", "fadefast", "fadeslow"],
  speed: ["1", "0.5", "2", "0.75", "1.5"],
    deliver: ["reels", "tiktok", "shorts", "youtube", "x", "linkedin", "facebook", "prores"],
};

const $ = (id) => document.getElementById(id);
const el = {
  gate: $("gate"),
  gateNote: $("gate-note"),
  signIn: $("clerk-signin"),
  app: $("app"),
  who: $("who"),
  signOut: $("signout"),
  sourceKind: $("source-kind"),
  sourceUrl: $("source-url"),
  sourceUpload: $("source-upload"),
  url: $("url-input"),
  file: $("file-input"),
  uploadStatus: $("upload-status"),
  trimPreset: $("opt-trim-preset"),
  trimStart: $("opt-trim-start"),
  trimEnd: $("opt-trim-end"),
  aspect: $("opt-aspect"),
  fitMode: $("opt-fit"),
  look: $("opt-look"),
  audio: $("opt-audio"),
  graphics: $("opt-graphics"),
  graphicsTitle: $("opt-graphics-title"),
  captions: $("opt-captions"),
  transition: $("opt-transition"),
  speed: $("opt-speed"),
  quality: $("opt-quality"),
    deliver: $("opt-deliver"),
  gpu: $("opt-gpu"),
  start: $("start"),
  reset: $("reset"),
  formStatus: $("form-status"),
  jobs: $("jobs"),
};

let clerk = null;
let token = null;

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

async function boot() {
  window.__bootRan = 1;
  for (let i = 0; i < 100 && !(window.Clerk && window.__internal_ClerkUICtor); i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  window.__bootPoll = { clerk: !!window.Clerk, ctor: !!window.__internal_ClerkUICtor };
  if (!window.Clerk || !window.__internal_ClerkUICtor) {
    showGate("Tidak dapat memuat Clerk. Periksa [CLERK_PUBLISHABLE_KEY].");
    return;
  }

  const key =
    document.querySelector("script[data-clerk-publishable-key]")?.dataset
      .clerkPublishableKey || "";

  // clerk-js auto-creates window.Clerk and may load() before @clerk/ui has
  // registered its component class, leaving that instance locked without UI
  // components. __internal_ClerkUICtor lands on the window early but its
  // internal component registry matures a few seconds later, so rebuild a new
  // instance each retry until mountSignIn succeeds (~9s budget).
  let mounted = false;
  for (let i = 0; i < 60 && !mounted; i++) {
    try {
      clerk = new window.Clerk.constructor(key);
      await clerk.load({ clerkUICtor: window.__internal_ClerkUICtor });
      (window.__bootLog ??= []).push({ i, phase: "loaded", user: !!clerk.user });
      if (clerk.user) {
        await onSignedIn();
      } else {
        showGate();
        clerk.mountSignIn(el.signIn, { afterSignInUrl: "/" });
      }
      mounted = true;
    } catch (err) {
      (window.__bootLog ??= []).push({ i, msg: err?.message, phase: mounted });
      if (i === 59) {
        // Bad key, blocked CDN or origin mismatch surfaces here too. Fail visibly.
        showGate(
          (i === 0 ? "Gagal memuat autentikasi. " : "Autentikasi gagal disiapkan. ") +
            (err?.message ?? ""),
        );
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  clerk.addListener(({ user }) => {
    if (user) onSignedIn();
    else showGate();
  });
}

function showGate(message) {
  el.gate.hidden = false;
  el.app.hidden = true;
  if (message) {
    el.gateNote.textContent = message;
    el.gateNote.hidden = false;
  }
}

async function onSignedIn() {
  el.gate.hidden = true;
  el.app.hidden = false;
  el.who.textContent = clerk.user.primaryEmailAddress?.emailAddress ?? clerk.user.id;
  await refreshToken();
  await loadJobs();
}

async function refreshToken() {
  if (!clerk.session) {
    token = null;
    return;
  }
  // Clerk's default session token is short-lived; fetch it per request group.
  token = await clerk.session.getToken();
}

async function api(path, options = {}) {
  if (!token) await refreshToken();
  const headers = { ...(options.headers ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body && !(options.body instanceof Blob) && typeof options.body !== "string") {
    headers["content-type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(API + path, { ...options, headers });
  if (res.status === 401) {
    // One retry after a refresh: the token may simply have expired.
    await refreshToken();
    headers.authorization = `Bearer ${token}`;
    const retried = await fetch(API + path, { ...options, headers });
    if (!retried.ok) throw new Error(await describe(retried));
    return retried;
  }
  if (!res.ok) throw new Error(await describe(res));
  return res;
}

async function describe(res) {
  try {
    const body = await res.json();
    return body.error ?? `permintaan gagal (${res.status})`;
  } catch {
    return `permintaan gagal (${res.status})`;
  }
}

// ---------------------------------------------------------------------------
// Source selection
// ---------------------------------------------------------------------------

el.sourceKind.addEventListener("change", () => {
  const isUrl = el.sourceKind.value === "url";
  el.sourceUrl.hidden = !isUrl;
  el.sourceUpload.hidden = isUrl;
});

/**
 * Upload the picked files directly to S3 with presigned PUTs.
 *
 * The server mints the `job_id` here and reserves the object keys against it, so
 * the job created in the next step can reuse that same id and reference exactly
 * these keys. The browser never invents an id.
 */
async function uploadFiles(fileList) {
  const files = Array.from(fileList);
  if (files.length === 0) throw new Error("Pilih satu berkas video.");

  const video = files.find((f) => f.type.startsWith("video/") || /\.(mp4|mov|mkv|webm|avi)$/i.test(f.name));
  const srt = files.find((f) => /\.srt$/i.test(f.name));
  if (!video) throw new Error("Pilih satu berkas video.");

  const presignBody = { filename: video.name, bytes: video.size, content_type: video.type || "video/mp4" };
  if (srt) {
    presignBody.sidecars = [{ filename: srt.name, bytes: srt.size, content_type: "text/plain" }];
  }

  el.uploadStatus.hidden = false;
  el.uploadStatus.dataset.state = "pending";
  el.uploadStatus.textContent = "Menyiapkan unggahan...";
  const res = await api("/api/uploads/presign", { method: "POST", body: presignBody });
  const { job_id: jobId, uploads } = await res.json();

  for (const item of uploads) {
    const file = item.name === video.name ? video : srt;
    el.uploadStatus.textContent = `Mengunggah ${item.name}...`;
    const put = await fetch(item.url, {
      method: "PUT",
      body: file,
      headers: { "content-type": item.content_type },
    });
    if (!put.ok) throw new Error(`unggahan ${item.name} gagal (${put.status})`);
  }

  const videoItem = uploads.find((u) => u.name === video.name);
  const srtItem = srt ? uploads.find((u) => u.name === srt.name) : undefined;

  el.uploadStatus.dataset.state = "ok";
  el.uploadStatus.textContent = "Unggahan selesai.";
  return { jobId, sourceKey: videoItem.key, srtKey: srtItem?.key ?? null };
}

// ---------------------------------------------------------------------------
// Build the structured step list (the whole point of the UI)
// ---------------------------------------------------------------------------

/**
 * Translate the current `<select>` values into the ordered step array the API
 * expects. No FFmpeg syntax appears anywhere: each entry is `{op, value}` with
 * a value drawn from the server's own vocabulary.
 */
function buildSteps({ srtKey }) {
  const steps = [];

  const trim = el.trimPreset.value;
  if (trim !== "none") {
    const start = Number(el.trimStart.value || 0);
    const end = Number(el.trimEnd.value || 0);
    if (!(end > start)) throw new Error("Detik selesai harus lebih besar dari detik mulai.");
    if (end - start < 0.5) throw new Error("Potongan harus minimal 0,5 detik.");
    steps.push({ op: "trim", value: { start_s: start, end_s: end } });
  }

  if (el.aspect.value !== "keep") {
    steps.push({ op: "fit", value: { aspect: el.aspect.value, mode: el.fitMode.value } });
  }

  if (el.look.value !== "none") {
    steps.push({ op: "look", value: { preset: el.look.value } });
  }

  if (el.audio.value !== "none") {
    steps.push({ op: "audio_clean", value: { preset: el.audio.value } });
  }

  if (el.graphics.value !== "none") {
    const title = el.graphicsTitle.value.trim();
    if (!title) throw new Error("Isi teks judul, atau pilih 'Tidak ada'.");
    steps.push({
      op: "graphics",
      value: { template: el.graphics.value, title, start_s: 0.2, duration_s: 2.5 },
    });
  }

  if (el.captions.value !== "none") {
    if (!srtKey) throw new Error("Subtitle butuh berkas .srt yang ikut diunggah.");
    steps.push({ op: "captions", value: { preset: el.captions.value, srt_key: srtKey } });
  }

  if (el.transition.value !== "none") {
    steps.push({ op: "transition", value: { preset: el.transition.value } });
  }

  if (el.speed.value !== "1") {
    steps.push({ op: "speed", value: { factor: Number(el.speed.value) } });
  }

  // Delivery is always last: the server rejects anything after it.
  steps.push({ op: "deliver", value: { preset: el.deliver.value, fit: "pad" } });
  return steps;
}

// ---------------------------------------------------------------------------
// Start a job
// ---------------------------------------------------------------------------

el.start.addEventListener("click", async () => {
  el.start.disabled = true;
  el.start.classList.add("is-busy");
  el.formStatus.hidden = false;
  el.formStatus.dataset.state = "pending";
  el.formStatus.textContent = "Menyiapkan pekerjaan...";
  try {
    const needsUpload = el.sourceKind.value === "upload";
    let upload = { jobId: null, sourceKey: null, srtKey: null };

    if (needsUpload) {
      upload = await uploadFiles(el.file.files);
    }

    const steps = buildSteps(upload);

    const source = needsUpload
      ? { kind: "upload", key: upload.sourceKey }
      : { kind: "url", url: el.url.value.trim() };

    if (source.kind === "url" && !source.url) throw new Error("Isi tautan video.");

    const res = await api("/api/jobs", {
      method: "POST",
      body: {
            // Reuse the id the presign step reserved, so the uploaded objects line
            // up with this job's prefix. The server re-checks ownership regardless.
            ...(upload.jobId ? { job_id: upload.jobId } : {}),
        source,
        steps,
        options: {
          gpu: el.gpu.value === "true",
          codec: "h264",
          quality: Number(el.quality.value),
        },
      },
    });
    const body = await res.json();
    el.formStatus.dataset.state = "ok";
    el.formStatus.textContent = `Pekerjaan ${body.job.job_id.slice(0, 8)} masuk antrean.`;
    await loadJobs();
  } catch (err) {
    if (el.uploadStatus.dataset.state === "pending") el.uploadStatus.dataset.state = "error";
    el.formStatus.dataset.state = "error";
    el.formStatus.textContent = err.message ?? String(err);
  } finally {
    el.start.disabled = false;
    el.start.classList.remove("is-busy");
  }
});

el.reset.addEventListener("click", () => {
  for (const node of document.querySelectorAll("select")) node.selectedIndex = 0;
  el.graphicsTitle.value = "";
  el.url.value = "";
  el.file.value = "";
  el.uploadStatus.hidden = true;
  el.uploadStatus.textContent = "";
  el.uploadStatus.dataset.state = "";
  el.formStatus.hidden = true;
  el.formStatus.textContent = "";
  el.formStatus.dataset.state = "";
});

// ---------------------------------------------------------------------------
// Job list + polling
// ---------------------------------------------------------------------------

const STATUS_LABEL = {
  queued: "Dalam antrean",
  provisioning: "Menyiapkan GPU",
  running: "Diproses",
  succeeded: "Selesai",
  failed: "Gagal",
  canceled: "Dibatalkan",
};

const STATUS_SUMMARY = {
  queued: "Menunggu giliran",
  provisioning: "Menyiapkan mesin",
  running: "Sedang diproses",
  succeeded: "Hasil siap diunduh",
  failed: "Berhenti karena galat",
  canceled: "Dihentikan pengguna",
};

const ACTIVE = new Set(["queued", "provisioning", "running"]);

/** A server status is never interpolated into a class; unknown ones get a fixed class. */
const statusClass = (status) => (Object.hasOwn(STATUS_LABEL, status) ? status : "unknown");
const statusLabel = (status) => STATUS_LABEL[status] ?? "Status tidak dikenal";

function make(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

async function loadJobs() {
  try {
    const res = await api("/api/jobs");
    const { jobs } = await res.json();
    render(jobs);
  } catch (err) {
    el.jobs.innerHTML = "";
    const li = make("li", "job failed");
    const error = make("p", "job-error");
    error.textContent = err.message ?? String(err);
    li.appendChild(error);
    el.jobs.appendChild(li);
  }
}

function render(jobs) {
  el.jobs.innerHTML = "";

  if (jobs.length === 0) {
    const li = make("li", "job job--empty");
    const title = make("p", "empty-title");
    title.textContent = "Belum ada pekerjaan";
    const sub = make("p", "empty-sub");
    sub.textContent = "Atur opsi di kiri lalu tekan “Mulai proses”.";
    li.append(title, sub);
    el.jobs.appendChild(li);
  }

  for (const job of jobs) {
    const status = statusClass(job.status);
    const li = make("li", `job ${status}`);

    const head = make("div", "job-head");
    const id = make("code", "job-id");
    id.textContent = String(job.job_id ?? "").slice(0, 8);
    const badge = make("span", `badge ${status}`);
    badge.textContent = statusLabel(job.status);
    head.append(id, badge);
    li.appendChild(head);

    // The job view nests progress; the flat fields are tolerated for old payloads.
    const progress = job.progress ?? {};
    const total = Number(progress.step_total ?? job.step_total) || 0;
    const index = Number(progress.step_index ?? job.step_index) || 0;
    const stepLabel = progress.label || job.step_label || "";

    const meta = make("p", "job-meta");
    const parts = [total > 0 ? `${total} langkah` : STATUS_SUMMARY[job.status] ?? "Tanpa rincian"];
    if (job.status === "running" && total > 0) {
      parts.push(`langkah ${index + 1}/${total}`);
      if (stepLabel) parts.push(stepLabel);
    }
    meta.textContent = parts.join(" · ");
    li.appendChild(meta);

    if (job.status === "running") {
      const bar = make("div", "job-progress");
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-label", "Progres langkah");
      bar.setAttribute("aria-valuemin", "0");
      const fill = make("div", "job-progress-bar");
      if (total > 0) {
        bar.setAttribute("aria-valuemax", String(total));
        bar.setAttribute("aria-valuenow", String(index + 1));
        fill.style.setProperty("--p", String(Math.min(Math.max((index + 1) / total, 0), 1)));
      } else {
        bar.classList.add("is-indeterminate");
      }
      bar.appendChild(fill);
      li.appendChild(bar);
    }

    if (job.error) {
      const error = make("p", "job-error");
      error.textContent = job.error;
      li.appendChild(error);
    }

    const actions = make("div", "job-actions");

    if (job.status === "succeeded" && job.outputs?.length) {
      for (const out of job.outputs) {
        const a = make("a", "btn btn-sm");
        a.href = out.url;                 // job-relative, server presigns it
        a.download = out.name;
        a.textContent = `Unduh ${out.name}`;
        actions.appendChild(a);
      }
    }
    if (ACTIVE.has(job.status)) {
      const cancel = make("button", "btn btn-sm btn-ghost");
      cancel.type = "button";
      cancel.textContent = "Batalkan";
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        cancel.classList.add("is-busy");
        try {
          await api(`/api/jobs/${encodeURIComponent(job.job_id)}/cancel`, { method: "POST" });
          await loadJobs();
        } catch (err) {
          cancel.disabled = false;
          cancel.classList.remove("is-busy");
          meta.textContent = err.message ?? String(err);
        }
      });
      actions.appendChild(cancel);
    }
    li.appendChild(actions);
    el.jobs.appendChild(li);
  }

  // Keep polling while anything is in flight. Stop entirely when idle so the
  // page is not a busy loop on a laptop.
  const active = jobs.some((j) => ACTIVE.has(j.status));
  clearTimeout(render.timer);
  if (active) render.timer = setTimeout(loadJobs, 3000);
}

el.signOut.addEventListener("click", async () => {
  await clerk.signOut();
  location.reload();
});

// Token refresh: a long job outlives a Clerk session token, so refresh on a
// timer rather than only on a 401.
setInterval(() => {
  if (clerk?.session) refreshToken().catch(() => {});
}, 45_000);

boot();

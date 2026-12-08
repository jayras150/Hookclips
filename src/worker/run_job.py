#!/usr/bin/env python3
"""
HookClip GPU worker entrypoint.

Runs INSIDE the rented Vast.ai instance. Responsibilities, in order:

  1. Materialise the source video (yt-dlp for a URL, HTTP GET for an upload).
  2. Execute the validated edit steps ONE AT A TIME, in the order given.
  3. Upload artifacts + the run log to S3 via presigned PUT URLs.
  4. Tell the backend it finished, so the backend destroys this instance.

Security posture:

  * The worker holds NO cloud credentials. S3 access is a set of short-lived
    presigned URLs scoped to this job's own keys; the Vast API key stays on the
    backend. A compromised worker can therefore only touch its own job.
  * The worker does NOT build FFmpeg arguments. Each step arrives as a
    pre-validated argv array from the backend (`src/steps.ts` -> `toCommand`).
    This script only substitutes three symbolic path tokens, and only on an
    exact full-argument match, so a user-supplied string can never become a
    flag.
  * Every path is confined to the job's own working directory; a token that
    would escape is a hard error.

Exit code is always 0 when the failure was already reported to the backend, so
the container does not appear to crash-loop.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request

WORKDIR = os.environ.get("HOOKCLIP_WORKDIR", "/work/job")
SKILL_DIR = os.environ.get("FFMPEG_SKILL_DIR", "/opt/ffmpeg-skill")
EPISODE_TIMEOUT = int(os.environ.get("HOOKCLIP_STEP_TIMEOUT", "3600"))

# The three path tokens the backend is allowed to emit.
TOK_IN = "@{in}"
TOK_OUT = "@{out}"
TOK_STAGED = "@{staged}"

# A stable, non-default User-Agent is mandatory: the public API sits behind
# Cloudflare bot protection, which answers the stdlib default `Python-urllib/x`
# with a 403. That silently killed every progress/finish beacon (job e88c214d),
# so the backend never learned the worker had finished and the GPU sat until
# canceled. Never rely on the interpreter's default UA here.
USER_AGENT = "HookClip-Worker/1.0"


class JobError(Exception):
    """A failure worth reporting verbatim to the user."""


# ---------------------------------------------------------------------------
# HTTP helpers (stdlib only; no requests, no boto3)
# ---------------------------------------------------------------------------


def http_json(url: str, payload: dict, timeout: int = 30) -> dict:
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        body = resp.read().decode("utf-8", "replace")
    return json.loads(body) if body.strip() else {}


def http_put_file(url: str, path: str, content_type: str = "application/octet-stream") -> None:
    size = os.path.getsize(path)
    with open(path, "rb") as fh:
        req = urllib.request.Request(
            url,
            data=fh,
            method="PUT",
            headers={
                "Content-Type": content_type,
                "Content-Length": str(size),
                "User-Agent": USER_AGENT,
            },
        )
        with urllib.request.urlopen(req, timeout=600) as resp:
            if resp.status not in (200, 201, 204):
                raise JobError(f"upload to storage failed with HTTP {resp.status}")


def _checked_scheme(url: str, allow_schemes) -> None:
    scheme = url.split(":", 1)[0].lower()
    # S3-compatible storage is normally HTTPS. A self-hosted MinIO on a private
    # network may only speak HTTP, and presigned URLs mirror the endpoint, so we
    # allow that behind an explicit opt-in rather than weakening the default.
    if scheme == "http" and os.environ.get("HOOKCLIP_ALLOW_HTTP") == "1":
        allow_schemes = (*allow_schemes, "http")
    if scheme not in allow_schemes:
        raise JobError(f"refusing to download from scheme '{scheme}'")


def http_get(url: str, allow_schemes=("https",)) -> str:
    """Fetch a small text resource (a manifest) with the same scheme policy."""
    _checked_scheme(url, allow_schemes)
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read().decode("utf-8")


def http_download(url: str, dest: str, allow_schemes=("https",)) -> None:
    _checked_scheme(url, allow_schemes)
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": USER_AGENT})
    tmp = dest + ".part"
    with urllib.request.urlopen(req, timeout=3600) as resp, open(tmp, "wb") as out:
        shutil.copyfileobj(resp, out, length=1024 * 256)
    os.replace(tmp, dest)


# ---------------------------------------------------------------------------
# Source acquisition
# ---------------------------------------------------------------------------


def fetch_url_source(url: str, dest: str, log) -> None:
    """Download a web video with yt-dlp.

    `--no-playlist` keeps a playlist URL from turning one job into hundreds of
    downloads; the size cap is enforced by yt-dlp so a hostile link cannot fill
    the disk (the backend also caps it, this is the second gate).
    """
    cmd = [
        "yt-dlp",
        "--no-playlist",
        "--no-part",
        "--no-progress",
        "--newline",
        "--max-filesize", os.environ.get("HOOKCLIP_MAX_SOURCE_MB", "2048") + "M",
        "--merge-output-format", "mp4",
        "-f", "bv*[height<=1080]+ba/b[height<=1080]/b",
        "--recode-video", "mp4",
        "-o", dest,
        "--",
        url,
    ]
    log("yt-dlp: fetching source")
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=EPISODE_TIMEOUT)
    log(proc.stdout, echo=False)
    if proc.returncode != 0:
        tail = (proc.stderr or "").strip().splitlines()[-4:]
        raise JobError("yt-dlp failed: " + " | ".join(tail))
    if not os.path.exists(dest) or os.path.getsize(dest) == 0:
        raise JobError("yt-dlp reported success but produced no file")


def fetch_upload_source(url: str, dest: str, log) -> None:
    log("storage: downloading uploaded source")
    http_download(url, dest)


def materialise_staged(manifest: dict, staged_dir: str, log) -> None:
    """Download the auxiliary files the steps read from ``staged/``.

    Caption burns read an SRT that the *browser* uploaded before the job was
    created. Those files live in the job's own ``input/`` prefix and arrive as
    presigned GET URLs in the manifest. Fetching them here (rather than passing
    a URL into argv) keeps the signed URL out of any log the user can download.
    """
    staged = manifest.get("staged") or {}
    if not staged:
        return
    os.makedirs(staged_dir, exist_ok=True)
    for name, url in staged.items():
        # The backend already reduced the name to a safe basename, but the name
        # keys this loop and becomes a path, so re-assert it here.
        if not name or "/" in name or "\\" in name or name in (".", ".."):
            raise JobError(f"invalid staged filename in manifest: {name}")
        # `auto.srt` is produced by the transcribe step on the GPU itself; there
        # is no presigned URL for it, so the manifest never lists it. Guard anyway.
        if name == "auto.srt":
            continue
        target = os.path.join(staged_dir, name)
        log(f"storage: fetching staged file {name}")
        http_download(url, target)
        if os.path.getsize(target) == 0:
            raise JobError(f"staged file {name} is empty")


# ---------------------------------------------------------------------------
# NVENC probe
# ---------------------------------------------------------------------------


def probe_nvenc(log) -> list[str]:
    """Return the NVENC encoder names this ffmpeg build lists, [] if absent.

    The ffmpeg-skill scripts accept `--hw` meaning NVENC off macOS, gated on
    `ffmpeg -encoders`. The build is the static BtbN one the Dockerfile pins
    (FFmpeg 9.1, NVENC compiled in). This probe runs *before* any step, so the
    log carries the encoder list even when every step is a no-op re-encode,
    and a missing NVENC is reported to the user, not silently run on the CPU.
    """
    encoders: list[str] = []
    try:
        proc = subprocess.run(
            ["ffmpeg", "-hide_banner", "-encoders"],
            capture_output=True, text=True, timeout=20,
        )
    except (OSError, subprocess.SubprocessError) as err:
        log(f"nvenc probe: ffmpeg -encoders failed: {err}", echo=False)
        return []
    if proc.returncode != 0:
        log(f"nvenc probe: ffmpeg -encoders exited {proc.returncode}", echo=False)
        return []
    for line in proc.stdout.splitlines():
        m = re.search(r"\b(h264_nvenc|hevc_nvenc|av1_nvenc)\b", line)
        if m and m.group(1) not in encoders:
            encoders.append(m.group(1))
    return encoders


def report_event(manifest: dict, level: str, message: str) -> None:
    """Surface a hardware warning to the user through the progress beacon.

    The worker only holds the progress/finish/artifact callback URLs; there is
    no separate events URL. So the warning rides the progress beacon's `label`,
    which the UI shows as the current step, and carries a `level` field the
    backend can persist once it reads one. Like every beacon this is
    best-effort: a dropped event must not fail a job.
    """
    url = manifest.get("progress_url")
    if not url:
        return
    try:
        http_json(
            url,
            {"step_index": 0, "step_total": len(manifest.get("steps") or []), "label": message, "level": level},
            timeout=15,
        )
    except (urllib.error.URLError, TimeoutError, ValueError) as err:
        print(f"event beacon ({level}) failed: {err}", file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Step execution
# ---------------------------------------------------------------------------


def resolve_args(raw_args: list[str], paths: dict[str, str]) -> list[str]:
    """Substitute the symbolic path tokens.

    Substitution is deliberately narrow:

      * A bare ``@{in}`` / ``@{out}`` / ``@{staged}`` argument is replaced
        wholesale.
      * A ``@{staged}/<name>`` argument is replaced only in that exact shape,
        and only when <name> is a plain basename. The backend already reduced
        the filename with ``basename()``, so nothing here can contain a path
        separator or ``..``.
      * Anything else is literal text, so a user's title can never smuggle a
        path or a flag.
    """
    table = {TOK_IN: paths["in"], TOK_OUT: paths["out"], TOK_STAGED: paths["staged"]}
    resolved: list[str] = []

    for arg in raw_args:
        if arg in table:
            resolved.append(table[arg])
        elif arg.startswith(TOK_STAGED + "/"):
            name = arg[len(TOK_STAGED) + 1:]
            if not name or "/" in name or "\\" in name or name in (".", ".."):
                raise JobError(f"invalid staged filename in step: {arg}")
            resolved.append(os.path.join(paths["staged"], name))
        else:
            resolved.append(arg)

    root = os.path.realpath(WORKDIR)
    for arg in resolved:
        if os.path.isabs(arg):
            real = os.path.realpath(arg)
            if real != root and not real.startswith(root + os.sep):
                raise JobError(f"step argument escapes the job workspace: {arg}")
    return resolved


def run_steps(manifest: dict, work: str, log) -> str:
    """Run every step sequentially, one process at a time.

    Each step gets its *own* output filename, so a step can never read and write
    the same file. The chain is strictly linear: the output of step N is the
    only possible input of step N+1.
    """
    staged = os.path.join(work, "staged")
    os.makedirs(staged, exist_ok=True)

    steps = manifest["steps"]
    total = len(steps)
    current = os.path.join(work, "current.mp4")
    final_output: str | None = None

    for item in steps:
        index = int(item["index"])
        label = str(item.get("label", item["script"]))
        log(f"step {index + 1}/{total}: {label}")
        report(manifest, index, total, label)

        paths = {
            "in": current,
            "out": os.path.join(work, f"step-{index}.mp4"),
            "staged": staged,
        }
        args = resolve_args(list(item["args"]), paths)

        script = str(item["script"])
        if script == "transcribe":
            # Whisper runs outside ffmpeg-skill: it is shipped as a standalone
            # script the bootstrap downloads, so it does not live under scripts/.
            cmd = ["python3", "/opt/hookclip/transcribe.py", *args]
        else:
            script_path = os.path.join(SKILL_DIR, "scripts", script)
            if not os.path.isfile(script_path):
                raise JobError(f"editing tool not found in image: {script}")
            cmd = [sys.executable, script_path, *args]
        started = time.time()
        proc = subprocess.run(
            cmd,
            cwd=work,
            capture_output=True,
            text=True,
            timeout=EPISODE_TIMEOUT,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
        )
        elapsed = time.time() - started
        log(proc.stdout, echo=False)
        if proc.stderr:
            log(proc.stderr, echo=False)

        if proc.returncode != 0:
            tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-6:]
            raise JobError(
                f"step {index + 1} ({label}) failed after {elapsed:.1f}s: "
                + (" | ".join(tail) if tail else f"exit {proc.returncode}")
            )

        produced = item.get("produces")
        if produced:
            # The backend told us this step writes a file; verify it really
            # exists before the next step consumes it. A silent no-op would
            # otherwise hand a stale file to the rest of the chain.
            produced_path = resolve_args([produced], paths)[0]
            if not os.path.exists(produced_path) or os.path.getsize(produced_path) == 0:
                raise JobError(f"step {index + 1} ({label}) did not produce an output file")

            if produced_path != current:
                try:
                    os.remove(current)
                except FileNotFoundError:
                    pass
                current = produced_path
            final_output = produced_path
            log(f"step {index + 1} done in {elapsed:.1f}s -> {os.path.basename(produced_path)}")

    if not final_output:
        raise JobError("the plan produced no output file")
    return final_output


# ---------------------------------------------------------------------------
# Backend reporting
# ---------------------------------------------------------------------------


def report(manifest: dict, index: int, total: int, label: str) -> None:
    url = manifest.get("progress_url")
    if not url:
        return
    try:
        http_json(url, {"step_index": index, "step_total": total, "label": label}, timeout=15)
    except (urllib.error.URLError, TimeoutError, ValueError) as err:
        # Progress is a nicety; never fail a job because a beacon was dropped,
        # but a silent drop is how a 403 from the CDN stayed invisible. Say so.
        print(f"progress beacon failed: {err}", file=sys.stderr, flush=True)


def finish(manifest: dict, status: str, error: str | None = None) -> None:
    # The single most important call the worker makes: without it the backend
    # keeps the job `running` forever and the GPU is not released. Retry rather
    # than firing once into a transient error, and scream on stderr if all fail.
    url = manifest.get("finish_url")
    if not url:
        print("finish_url missing from manifest; backend will never see the result", file=sys.stderr, flush=True)
        return
    last: Exception | None = None
    for attempt in range(3):
        try:
            http_json(url, {"status": status, "error": error}, timeout=30)
            return
        except (urllib.error.URLError, TimeoutError, ValueError) as err:
            last = err
            time.sleep(2 * (attempt + 1))
    print(f"FINISH CALLBACK FAILED after retries: {last}", file=sys.stderr, flush=True)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main() -> int:
    # The manifest arrives either as argv[1] (bootstrap downloads it first, which
    # is what lets the download be retried) or via HOOKCLIP_MANIFEST_URL (the env
    # var the backend also sets, so an operator can point the runner at a URL
    # without staging a file). Both are supported and cross-checked.
    manifest_path = sys.argv[1] if len(sys.argv) >= 2 else None
    manifest_url = os.environ.get("HOOKCLIP_MANIFEST_URL")
    if manifest_path is None and not manifest_url:
        print("usage: run_job.py <manifest.json>  (or set HOOKCLIP_MANIFEST_URL)", file=sys.stderr)
        return 2

    if manifest_path:
        with open(manifest_path, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
    else:
            # No manifest means no callback URLs, so a failure here cannot be reported
            # to the backend: exit non-zero and let the reaper destroy the instance.
            try:
                manifest = json.loads(http_get(manifest_url))
            except (OSError, ValueError, JobError) as err:
                print(f"could not fetch the manifest: {err}", file=sys.stderr)
                return 3

    work = WORKDIR
    os.makedirs(work, exist_ok=True)
    log_path = os.path.join(work, "worker.log")
    log_fh = open(log_path, "w", encoding="utf-8", buffering=1)

    def log(message: str, echo: bool = True) -> None:
        line = f"{time.strftime('%Y-%m-%dT%H:%M:%S')} {message}"
        log_fh.write(line + "\n")
        if echo:
            print(line, flush=True)

    job_id = manifest.get("job_id", "")
    log(f"job {job_id} starting on instance {os.environ.get('VAST_INSTANCE_ID', '?')}")

    try:
        # The backend also passes the expected id in the environment. Cross-checking
        # it turns "a manifest for another job somehow landed here" into a loud
        # failure instead of writing to the wrong owner's storage prefix.
        expected = os.environ.get("HOOKCLIP_JOB_ID")
        if not job_id:
            raise JobError("manifest is missing job_id")
        if expected and expected != job_id:
            raise JobError(f"manifest job {job_id} does not match HOOKCLIP_JOB_ID {expected}")

        # Beacon before the potentially long source download: with it, the backend
        # sees the worker is alive seconds after boot instead of after the whole
        # download, so a dead worker and a slow download stop looking identical.
        report(manifest, 0, len(manifest.get("steps") or []), "fetching source")

        source = manifest["source"]
        dest = os.path.join(work, "current.mp4")
        if source["kind"] == "url":
            fetch_url_source(source["url"], dest, log)
        else:
            fetch_upload_source(source["download_url"], dest, log)

        size_mb = os.path.getsize(dest) / (1024 * 1024)
        log(f"source ready: {size_mb:.1f} MB")

        materialise_staged(manifest, os.path.join(work, "staged"), log)

        # Report GPU acceleration up front. --hw means NVENC off macOS; if the
        # build lacks it the steps fall back to the CPU silently, so say why.
        encoders = probe_nvenc(log)
        if encoders:
            log(f"NVENC ready: {', '.join(encoders)}")
        else:
            message = "NVENC unavailable; falling back to CPU"
            log(message)
            report_event(manifest, "warn", message)

        artifact = run_steps(manifest, work, log)
        log(f"all steps complete: {os.path.basename(artifact)}")

        # Upload artifact(s). The manifest maps logical name -> presigned URL;
        # the backend chose both, so the worker cannot name a key itself.
        for name, spec in manifest["uploads"].items():
            if name.endswith(".log"):
                continue
            log(f"uploading {name}")
            http_put_file(spec["url"], artifact, spec.get("content_type", "video/mp4"))
            report_bytes(manifest, name, os.path.getsize(artifact))

        log("job succeeded")
        log_fh.close()
        upload_log(manifest, log_path)
        finish(manifest, "succeeded")
        return 0

    except subprocess.TimeoutExpired:
        message = "a step exceeded the time limit and was stopped"
        log(f"FAILED: {message}")
        log_fh.close()
        upload_log(manifest, log_path)
        finish(manifest, "failed", message)
        return 0

    except JobError as err:
        log(f"FAILED: {err}")
        log_fh.close()
        upload_log(manifest, log_path)
        finish(manifest, "failed", str(err))
        return 0

    except Exception:  # noqa: BLE001 - any crash must still be reported
        detail = traceback.format_exc()
        log("FAILED with unexpected error:\n" + detail)
        log_fh.close()
        upload_log(manifest, log_path)
        finish(manifest, "failed", detail.strip().splitlines()[-1][:500])
        return 0


def report_bytes(manifest: dict, name: str, size: int) -> None:
    url = manifest.get("artifact_url")
    if not url:
        return
    try:
        http_json(url, {"name": name, "bytes": size}, timeout=15)
    except (urllib.error.URLError, TimeoutError, ValueError) as err:
        print(f"artifact beacon failed: {err}", file=sys.stderr, flush=True)


def upload_log(manifest: dict, log_path: str) -> None:
    for name, spec in manifest.get("uploads", {}).items():
        if name.endswith(".log"):
            try:
                http_put_file(spec["url"], log_path, "text/plain; charset=utf-8")
            except (OSError, urllib.error.URLError):
                print("could not upload the run log", file=sys.stderr)
            return


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""
End-to-end verification of the GPU worker against the REAL toolchain.

This runs `run_job.py` exactly as the container would, but with:

  * a real FFmpeg-generated source clip,
  * the real, unmodified `ffmpeg-skill` scripts from the cloned repo,
  * real FFmpeg binaries,
  * a local HTTP server standing in for the backend and for S3.

If this passes, the sequential-execution contract holds: steps run one process
at a time, each reads the previous step's output, and the final artifact is a
real, decodable video.

Usage: python tools/verify_worker.py
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer, HTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILL_DIR = os.path.join(ROOT, ".refs", "ffmpeg-skill")
SKILL_REPO = "https://github.com/kajisho5/ffmpeg-skill.git"
SKILL_REF = "main"  # keep in step with worker/Dockerfile ARG FFMPEG_SKILL_REF
RUNNER = os.path.join(ROOT, "src", "worker", "run_job.py")
USER_ID = "user_verify0000000000000000"
JOB_ID = "11111111-1111-4111-8111-111111111111"


def ensure_skill_repo() -> str:
    """
    Return a usable ffmpeg-skill checkout, cloning it on demand.

    The GPU image pins the same repository and ref, so verifying against a fresh
    clone here proves the scripts the container will actually run. A pre-existing
    checkout under .refs/ is reused when present so repeat runs stay offline.
    """
    if os.path.isdir(os.path.join(SKILL_DIR, "scripts")):
        return SKILL_DIR
    if not shutil.which("git"):
        sys.exit(
            "ffmpeg-skill is not vendored and git is unavailable; install git or "
            f"place a checkout at {SKILL_DIR}"
        )
    print(f"  ..  cloning ffmpeg-skill @ {SKILL_REF} (one time)")
    os.makedirs(os.path.dirname(SKILL_DIR), exist_ok=True)
    rc = subprocess.run(
        ["git", "clone", "--depth", "1", "--branch", SKILL_REF, SKILL_REPO, SKILL_DIR],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    if rc.returncode != 0:
        sys.exit(f"could not clone {SKILL_REPO}: {rc.stdout.strip()}")
    if not os.path.isfile(os.path.join(SKILL_DIR, "scripts", "cut.py")):
        sys.exit(f"clone at {SKILL_DIR} is missing scripts/cut.py")
    return SKILL_DIR

received: dict[str, bytes] = {}
posts: list[dict] = []


class FakeCloud(BaseHTTPRequestHandler):
    """Stands in for both S3 (PUT/GET) and the backend callback routes."""

    def log_message(self, *args):  # silence
        return

    def do_PUT(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        received[self.path] = body
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        body = received.get(self.path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length) or b"{}")
        posts.append({"path": self.path, **payload})
        self.send_response(200)
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"{}")


def ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if not exe:
        sys.exit("ffmpeg not on PATH")
    return exe


def make_source(path: str) -> None:
    """A 10-second 1280x720 clip with a tone, so audio steps have real input."""
    subprocess.run(
        [
            ffmpeg(), "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=10",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", path,
        ],
        check=True,
    )


def probe_ok(path: str) -> tuple[int, int, float]:
    """Return (width, height, duration) or raise."""
    out = subprocess.run(
        [
            "ffprobe" if shutil.which("ffprobe") else os.path.join(os.path.dirname(ffmpeg()), "ffprobe.exe"),
            "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height:format=duration",
            "-of", "json", path,
        ],
        capture_output=True, text=True, check=True,
    ).stdout
    data = json.loads(out)
    stream = data["streams"][0]
    return int(stream["width"]), int(stream["height"]), float(data["format"]["duration"])


def assert_worker_refuses(label: str, manifest_obj: dict, base: str,
                          env_overrides: dict[str, str], expect_in: str,
                          *, rc: int = 0, use_argv: bool = True) -> None:
    """The worker must refuse, and (when it has callback URLs) report the failure.

    `rc=0` means "reported a failure to the backend and exited cleanly"; a
    non-zero rc means the run died before it could report anything. The manifest
    is repointed at a sink owned by this helper, so a stray post to the main
    harness can never be mistaken for a refusal.
    """
    posts: list[dict] = []

    class Sink(BaseHTTPRequestHandler):
        def do_GET(self):
            body = self.server.serves.get(self.path)
            if body is None:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            posts.append({"path": self.path, "body": json.loads(self.rfile.read(n) or b"{}")})
            self.send_response(200)
            self.end_headers()

        def log_message(self, *a):
            pass

    sink = ThreadingHTTPServer(("127.0.0.1", 0), Sink)
    sink.serves = {}
    thread = threading.Thread(target=sink.serve_forever, daemon=True)
    thread.start()
    tmpdir = tempfile.mkdtemp()
    try:
        sink_base = f"http://127.0.0.1:{sink.server_port}"
        body = json.dumps(manifest_obj).replace(base, sink_base).encode()
        sink.serves["/manifest.json"] = body
        path = os.path.join(tmpdir, "manifest.json")
        with open(path, "wb") as fh:
            fh.write(body)
        argv = [sys.executable, RUNNER] + ([path] if use_argv else [])
        env = {**os.environ, **env_overrides}
        proc = subprocess.run(argv, capture_output=True, text=True, env=env)
    finally:
        sink.shutdown()
        sink.server_close()
        shutil.rmtree(tmpdir, ignore_errors=True)

    assert proc.returncode == rc, f"{label}: exited {proc.returncode}, expected {rc}\n{proc.stderr[-1500:]}"
    if rc != 0:
        assert expect_in in proc.stderr, (
            f"{label}: refusal did not mention {expect_in!r}: {proc.stderr[-800:]}"
        )
        print(f"  ok  {label} (exit {rc})")
        return

    finishes = [p["body"] for p in posts if p["path"] == "/cb/finish"]
    assert finishes, f"{label}: worker did not report a failure"
    assert finishes[-1]["status"] == "failed", f"{label}: status was {finishes[-1]['status']}"
    assert expect_in in (finishes[-1].get("error") or ""), (
        f"{label}: error did not mention {expect_in!r}: {finishes[-1].get('error')}"
    )
    print(f"  ok  {label}")


def main() -> int:
    skill_dir = ensure_skill_repo()

    tmp = tempfile.mkdtemp(prefix="hookclip-verify-")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeCloud)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"

    try:
        work = os.path.join(tmp, "work")
        os.makedirs(work)

        # 1. Source arrives via the "upload" path (presigned GET).
        src = os.path.join(tmp, "source.mp4")
        make_source(src)
        with open(src, "rb") as fh:
            received["/inputs/source.mp4"] = fh.read()
        w0, h0, d0 = probe_ok(src)
        print(f"source: {w0}x{h0} {d0:.1f}s")

        # 2. An SRT to burn, delivered through the staged map.
        srt = os.path.join(tmp, "captions.srt")
        with open(srt, "w", encoding="utf-8") as fh:
            fh.write("1\n00:00:00,500 --> 00:00:02,500\nHalo dari HookClip\n\n"
                     "2\n00:00:03,000 --> 00:00:05,500\nLangkah berurutan\n")
        with open(srt, "rb") as fh:
            received["/inputs/captions.srt"] = fh.read()

        # 3. Build the manifest with the SAME generator the backend uses, so
        #    this test proves the real argv contract, not a hand-written one.
        manifest_js = {
            "job_id": "11111111-1111-4111-8111-111111111111",
            "source": {"kind": "upload", "download_url": f"{base}/inputs/source.mp4"},
            "staged": {"captions.srt": f"{base}/inputs/captions.srt"},
            "uploads": {
                "result.mp4": {"url": f"{base}/out/result.mp4", "content_type": "video/mp4"},
                "worker.log": {"url": f"{base}/out/worker.log", "content_type": "text/plain"},
            },
            "progress_url": f"{base}/cb/progress",
            "finish_url": f"{base}/cb/finish",
            "artifact_url": f"{base}/cb/artifact",
        }
        steps = [
            {"op": "trim", "value": {"start_s": 1, "end_s": 8}},
                    {"op": "fit", "value": {"aspect": "9:16", "mode": "crop"}},
                    {"op": "look", "value": {"preset": "warm"}},
                    {"op": "audio_clean", "value": {"preset": "voice+denoise"}},
                    {"op": "graphics", "value": {"template": "hook", "title": "Halo HookClip", "start_s": 0.2, "duration_s": 2.5}},
                    {"op": "captions", "value": {"preset": "bold", "srt_key": f"users/{USER_ID}/jobs/{JOB_ID}/input/captions.srt"}},
                    {"op": "speed", "value": {"factor": 1.0}},
                    {"op": "transition", "value": {"preset": "fade"}},
                    {"op": "deliver", "value": {"preset": "reels", "fit": "pad"}},
        ]
        plan = json.dumps({"steps": steps}).encode()
        tmp_plan = os.path.join(tmp, "plan.json")
        with open(tmp_plan, "wb") as fh:
            fh.write(plan)

        cloud_path = os.path.join(tmp, "cloud.json")
        with open(cloud_path, "w", encoding="utf-8") as fh:
            json.dump(manifest_js, fh)

        emitted = subprocess.run(
            [
                "node", "--experimental-strip-types", "--no-warnings",
                os.path.join(ROOT, "tools", "emit_manifest.ts"),
                tmp_plan, cloud_path,
            ],
            capture_output=True, text=True, cwd=ROOT,
        )
        if emitted.returncode != 0:
            sys.stderr.write(emitted.stdout + emitted.stderr)
            sys.exit("could not emit the manifest from the real backend generator")
        manifest = json.loads(emitted.stdout)
        manifest_path = os.path.join(tmp, "manifest.json")
        with open(manifest_path, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh)
        # Also serve it, so the HOOKCLIP_MANIFEST_URL path can be exercised.
        with open(manifest_path, "rb") as fh:
            received["/manifest.json"] = fh.read()
        print("planned steps:")
        for s in manifest["steps"]:
            print(f"  {s['index']}. {s['script']:<14} {s['args']}")

        env = {
            **os.environ,
            "FFMPEG_SKILL_DIR": skill_dir,
            "HOOKCLIP_STEP_TIMEOUT": "600",
            "HOOKCLIP_ALLOW_HTTP": "1",
            "HOOKCLIP_JOB_ID": manifest["job_id"],
        }
        proc = subprocess.run(
            [sys.executable, RUNNER, manifest_path],
            capture_output=True, text=True, env=env,
        )
        print("\n--- worker stdout (tail) ---")
        for line in proc.stdout.strip().splitlines()[-14:]:
            print(" ", line)
        if proc.stderr.strip():
            print("--- worker stderr ---")
            print(proc.stderr.strip()[-2000:])

        finishes = [p for p in posts if p["path"] == "/cb/finish"]
        assert proc.returncode == 0, f"worker exited {proc.returncode}"
        assert finishes, "worker never called /finish"
        status = finishes[-1].get("status")
        assert status == "succeeded", f"worker reported {status}: {finishes[-1].get('error')}"

        artifact = received.get("/out/result.mp4")
        assert artifact, "no artifact was uploaded"
        assert len(artifact) > 10_000, f"artifact suspiciously small: {len(artifact)} bytes"

        # Write it back out so we can probe the real file.
        out_path = os.path.join(tmp, "result.mp4")
        with open(out_path, "wb") as fh:
            fh.write(artifact)
        w, h, d = probe_ok(out_path)
        print(f"\nartifact: {len(artifact):,} bytes, {w}x{h}, {d:.2f}s")

        # The plan trimmed to 1..8 => 7s, then the deliver preset re-encodes.
        assert abs(w - h * 9 / 16) <= 2, f"expected 9:16, got {w}x{h}"
        assert 6.0 <= d <= 8.0, f"expected ~7s after trim, got {d:.2f}s"

        progress = [p for p in posts if p["path"] == "/cb/progress"]
        # One beacon per step, plus the "fetching source" one run_job.py sends
        # before the download so a dead worker and a slow download differ.
        assert len(progress) == len(manifest["steps"]) + 1, (
            f"expected {len(manifest['steps']) + 1} progress beacons, got {len(progress)}"
        )
        assert progress[0]["label"] == "fetching source", progress[0]
        labels = [p["label"] for p in progress]
        print("progress beacons: " + " -> ".join(labels))
        assert received.get("/out/worker.log"), "the run log was not uploaded"

        print("\nnegative cases:")
        # A manifest whose job_id disagrees with the id the backend injected must
        # be refused: proceeding would upload into another job's prefix.
        assert_worker_refuses(
            "refuses a manifest for a different job",
            manifest, base,
            {**env, "HOOKCLIP_JOB_ID": "22222222-2222-4222-8222-222222222222"},
            "does not match HOOKCLIP_JOB_ID",
        )
        # The same manifest fetched over plain HTTP without the opt-in must be
        # refused, so a downgrade of the manifest fetch cannot silently succeed.
        # No callbacks are reachable here, so the run exits non-zero instead.
        plain = os.environ.copy()
        plain.pop("HOOKCLIP_ALLOW_HTTP", None)
        assert_worker_refuses(
            "refuses a plain-HTTP manifest without the opt-in",
            manifest, base,
            {**plain, "HOOKCLIP_ALLOW_HTTP": "", "HOOKCLIP_MANIFEST_URL": f"{base}/manifest.json"},
            "scheme",
            rc=3, use_argv=False,
        )

        print("\nWORKER E2E PASSED")
        return 0
    finally:
        srv.shutdown()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())

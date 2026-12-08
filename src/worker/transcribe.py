#!/usr/bin/env python3
"""GPU speech-to-text for a job's source video.

Runs INSIDE the Vast.ai instance, invoked by run_job.py when a captions step
asks for transcription. The model is fixed here, not passed in argv: a flat
argv array is what keeps a user value from ever becoming a flag.

Uses openai-whisper (PyTorch) directly, not faster-whisper/CT2, so the model
name is the official one (`large-v3-turbo`). This script refuses to fall back
to CPU: a whisper run on the CPU takes far longer than the job budget, so a
missing CUDA is a hard error the user sees, not a silent slow path.
"""

from __future__ import annotations

import argparse
import os
import sys

# Model weights are cached here; provisioning pre-fetches to the same path so
# the first job does not pay the download. Matches download_root below.
CACHE_DIR = "/opt/hookclip/whisper"

DEFAULT_MODEL = "large-v3-turbo"


def srt_time(seconds: float) -> str:
    """HH:MM:SS,mmm, the only timestamp form SRT accepts."""
    ms = int(round(max(0.0, seconds) * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def write_srt(segments, out_path: str) -> None:
    with open(out_path, "w", encoding="utf-8") as fh:
        for i, seg in enumerate(segments, start=1):
            text = (seg.get("text") or "").strip()
            if not text:
                continue
            fh.write(f"{i}\n{srt_time(seg['start'])} --> {srt_time(seg['end'])}\n{text}\n\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Transcribe a video to SRT on the GPU.")
    parser.add_argument("input")
    parser.add_argument("output")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    args = parser.parse_args()

    try:
        import whisper
    except ImportError:
        print("openai-whisper not installed", file=sys.stderr)
        return 2

    try:
        import torch

        if not torch.cuda.is_available():
            print("CUDA unavailable (openai-whisper): no GPU device", file=sys.stderr)
            return 3

        os.makedirs(CACHE_DIR, exist_ok=True)
        model = whisper.load_model(args.model, device="cuda", download_root=CACHE_DIR)
        print("transcribe: device=cuda", flush=True)

        # fp16 is a transcribe() option, not a load_model() one. Old/Pascal
        # cards reject fp16 outright; fall back to fp32 on the GPU (never CPU).
        try:
            result = model.transcribe(args.input, fp16=True)
        except Exception as err:  # noqa: BLE001 - card-specific fp16 rejection
            if "fp16" not in str(err).lower() and "compute" not in str(err).lower():
                raise
            print("transcribe: fp16 unsupported on this GPU, using fp32", flush=True)
            result = model.transcribe(args.input, fp16=False)
        collected = result.get("segments") or []
        print(f"transcribe: {result.get('language')} ({len(collected)} segments)", flush=True)
        for seg in collected:
            print(f"transcribe: [{srt_time(seg['start'])}] {seg['text'].strip()}", flush=True)
    except Exception as err:  # noqa: BLE001 - a CUDA failure must be explicit, never CPU
        message = str(err).lower()
        if any(k in message for k in ("cuda", "cublas", "cudnn", "gpu", "device")):
            print(f"CUDA unavailable (openai-whisper GPU): {err}", file=sys.stderr)
            return 3
        # Not a GPU problem: surface the real error instead of mislabelling it.
        raise

    # An empty transcript is still a valid (empty) SRT; caption.py would then
    # burn nothing. Fail loudly instead so the user sees why.
    if not collected:
        print("transcribe: no speech detected", file=sys.stderr)
        return 4

    write_srt(collected, args.output)
    print(f"transcribe: wrote {len(collected)} cue(s) to {args.output}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

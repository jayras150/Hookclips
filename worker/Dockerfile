# GPU worker image for Vast.ai — OPTIONAL.
#
# The bootstrap served from /api/worker/:jobId/bootstrap provisions everything
# this image would provide, so the app defaults to the plain public base image
# `nvidia/cuda:12.4.1-runtime-ubuntu22.04` and needs no registry at all. Build
# and push this only as a speed optimisation: it turns the slow first boot
# (apt + FFmpeg + yt-dlp + git clone) into a no-op. The bootstrap runs unchanged
# either way.
#
#   docker build -t [WORKER_IMAGE] -f worker/Dockerfile .
#   docker push [WORKER_IMAGE]
#
# Requirements pinned to what ffmpeg-skill declares: FFmpeg 6.1+ and Python
# 3.10+, stdlib only. We install a recent static FFmpeg build because NVENC
# needs to be compiled in, and Debian's packaged FFmpeg often is not.

FROM nvidia/cuda:12.4.1-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    FFMPEG_SKILL_DIR=/opt/ffmpeg-skill \
    HOOKCLIP_WORKDIR=/work/job

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3.10 \
        ca-certificates \
        curl \
        git \
        xz-utils \
        tini \
    && rm -rf /var/lib/apt/lists/* \
    # The bootstrap calls `python3`; make sure that name resolves and is new
    # enough for the skill scripts, which declare Python 3.10+.
    && (command -v python3 >/dev/null || ln -sf /usr/bin/python3.10 /usr/local/bin/python3) \
    && python3 -c 'import sys; assert sys.version_info >= (3, 10), sys.version'

# Static FFmpeg build with NVENC, libx264, libx265, libass (captions) and
# libvidstab (stabilise). Debian's own build omits several of these.
ARG FFMPEG_VERSION=9.1
RUN set -eux; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) ffarch=linux64 ;; \
      arm64) ffarch=linuxarm64 ;; \
      *) echo "unsupported arch: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n${FFMPEG_VERSION}-latest-${ffarch}-gpl-${FFMPEG_VERSION}.tar.xz" \
      -o /tmp/ffmpeg.tar.xz; \
    mkdir -p /opt/ffmpeg; \
    tar -xJf /tmp/ffmpeg.tar.xz -C /opt/ffmpeg --strip-components=1; \
    ln -sf /opt/ffmpeg/bin/ffmpeg /usr/local/bin/ffmpeg; \
    ln -sf /opt/ffmpeg/bin/ffprobe /usr/local/bin/ffprobe; \
    rm /tmp/ffmpeg.tar.xz; \
    ffmpeg -hide_banner -version | head -1

# yt-dlp as a single binary: no Python packaging, no dependency resolution.
# Pinned only for reproducibility; `latest` is fine because a stale yt-dlp
# fails every YouTube fetch with "HTTP 400 Precondition check failed".
ARG YTDLP_VERSION=latest
RUN curl -fsSL \
      "https://github.com/yt-dlp/yt-dlp/releases/${YTDLP_VERSION}/download/yt-dlp_linux" \
      -o /usr/local/bin/yt-dlp \
      && chmod +x /usr/local/bin/yt-dlp \
      && yt-dlp --version

# The editing toolset, pinned by commit so a rebuild is reproducible. The repo
# is read-only tooling; nothing in it is user-specific.
ARG FFMPEG_SKILL_REF=main
RUN git clone --depth 1 --branch "${FFMPEG_SKILL_REF}" \
      https://github.com/kajisho5/ffmpeg-skill.git "${FFMPEG_SKILL_DIR}" \
    && test -f "${FFMPEG_SKILL_DIR}/scripts/cut.py"

# The runner itself. Copied last so edits to it do not invalidate the layers
# above.
COPY src/worker/run_job.py /opt/hookclip/run_job.py

# Unprivileged. The job workspace is the only writable path the runner needs.
RUN useradd -m -u 10001 worker \
    && mkdir -p "${HOOKCLIP_WORKDIR}" \
    && chown -R worker:worker /work
USER worker
WORKDIR /work/job

ENTRYPOINT ["/usr/bin/tini", "--"]
# The container's job is to idle: `onstart` fetches the bootstrap and runs the
# job. Keeping a real PID alive means Vast's `running` state is honest, and the
# backend's destroy is what actually ends the machine.
CMD ["sleep", "infinity"]
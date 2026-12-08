#!/bin/bash
# Verify the requeued job actually encodes on NVENC, not the CPU.
set -u
export PATH=/opt/hookclip-runtime/bin:$PATH
cd /opt/hookclip
set -a; . ./.env; set +a
export JOB=${JOB:-3061bc39-e20d-414a-8c40-0d69ec853c34}

ip=""; port=""
for i in $(seq 1 60); do
  out=$(node tools/gpuprobe.cjs 2>/dev/null)
  set -- $out
  st=$1; ip=$2; port=$3; id=$4
  if [ "$st" = "running" ] && [ -n "$ip" ] && [ -n "$port" ]; then
    echo "instance $id running at $ip:$port"
    break
  fi
  ip=""
  sleep 10
done

if [ -n "$ip" ]; then
  for j in $(seq 1 30); do
    if ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=6 -p "$port" root@"$ip" 'command -v ffmpeg >/dev/null && ffmpeg -hide_banner -encoders 2>/dev/null | grep -q h264_nvenc' 2>/dev/null; then
      echo "NVENC encoder present on instance"
      ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=8 -p "$port" root@"$ip" 'ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc=d=2:s=1280x720 -c:v h264_nvenc -f null - && echo ENCODE_OK || echo ENCODE_FAIL' 2>&1 | tail -3
      break
    fi
    sleep 10
  done
else
  echo "no running instance observed"
fi

echo "waiting for job to finish..."
for i in $(seq 1 80); do
  st=$(node tools/statusjob.cjs 2>/dev/null)
  case "$st" in
    succeeded|failed|canceled) echo "job $st"; break;;
  esac
  sleep 15
done

node tools/fetchworker.cjs

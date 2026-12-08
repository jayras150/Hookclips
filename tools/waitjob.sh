#!/bin/bash
# Runs detached on the VPS: wait for the job to reach a terminal state, then
# dump the worker.log lines that prove whether encoding ran on NVENC or the CPU.
set -u
export PATH=/opt/hookclip-runtime/bin:$PATH
cd /opt/hookclip
set -a; . ./.env; set +a
export JOB=${JOB:-3061bc39-e20d-414a-8c40-0d69ec853c34}
OUT=/opt/hookclip/waitjob.out
: > "$OUT"
for i in $(seq 1 120); do
  st=$(node tools/statusjob.cjs 2>/dev/null)
  pr=$(node -e 'const p=require("postgres");(async()=>{const s=p(process.env.DATABASE_URL,{max:1});const r=await s`select step_index,step_total,label from job_progress where job_id=${process.env.JOB}`;await s.end();console.log(r[0]?r[0].step_index+"/"+r[0].step_total+" "+r[0].label:"none")})()' 2>/dev/null)
  echo "$(date -u +%H:%M:%S) status=$st progress=$pr" >> "$OUT"
  case "$st" in
    succeeded|failed|canceled) break;;
  esac
  sleep 20
done
echo "---- worker.log ----" >> "$OUT"
node tools/fetchworker.cjs >> "$OUT" 2>&1
echo "---- done ----" >> "$OUT"

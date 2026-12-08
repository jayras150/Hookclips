const postgres = require("postgres");
(async () => {
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const [j] = await sql`select user_id, job_id, status from jobs where job_id=${process.env.JOB}`;
  await sql.end();
  if (!j) return console.log("job missing");
  const s = await import("/opt/hookclip/src/storage.ts");
  const st = new s.StorageClient();
  for (const name of ["worker.log", "bootstrap.log"]) {
    try {
      const b = await st.getObject(`users/${j.user_id}/jobs/${j.job_id}/logs/${name}`);
      const lines = new TextDecoder().decode(b).split(/\r?\n/)
        .filter((l) => /NVENC|hw_fallback|encoded on the CPU|CUDA|transcribe|Whisper/i.test(l))
        .slice(-30);
      console.log(`[${j.status}] ${name}:\n${lines.join("\n") || "(no matching lines)"}`);
    } catch (e) {
      console.log(`${name} missing: ${(e.message || e).slice(0, 100)}`);
    }
  }
})().catch((e) => console.log("error " + e.message));

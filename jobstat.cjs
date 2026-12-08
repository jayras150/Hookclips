const postgres = require("postgres");
const fs = require("fs");
const url = fs.readFileSync("/opt/hookclip/.env", "utf8").split("\n").find(l => l.startsWith("DATABASE_URL=")).slice(13).trim();
const id = process.argv[2];
(async () => {
  const sql = postgres(url, { max: 1 });
  const [j] = await sql`select status, error from jobs where job_id = ${id}`;
  const [p] = await sql`select step_index, step_total, label from job_progress where job_id = ${id}`;
  const [i] = await sql`select offer_id, vast_instance_id from instances where job_id = ${id} limit 1`;
  const ev = await sql`select level, message from job_events where job_id = ${id} order by seq`;
  console.log("status=" + (j ? j.status : "missing"));
  console.log("gpu=" + (i ? i.offer_id + "/" + i.vast_instance_id : "-"));
  console.log("progress=" + (p ? p.step_index + "/" + p.step_total + " " + p.label : "none"));
  if (j && j.error) console.log("error=" + j.error.slice(0, 500));
  for (const e of ev) console.log("  [" + e.level + "] " + e.message.slice(0, 240));
  await sql.end();
})();

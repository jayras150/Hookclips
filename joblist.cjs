const postgres = require("postgres");
const fs = require("fs");
const url = fs.readFileSync("/opt/hookclip/.env", "utf8").split("\n").find(l => l.startsWith("DATABASE_URL=")).slice(13).trim();
(async () => {
  const sql = postgres(url, { max: 1 });
  const r = await sql`select job_id, status, created_at, updated_at from jobs order by created_at desc limit 8`;
  for (const x of r) console.log(x.job_id.slice(0, 8), x.status.padEnd(12), x.created_at.toISOString(), "->", x.updated_at.toISOString());
  const d = await sql`select now() as n`;
  console.log("now", d[0].n.toISOString());
  await sql.end();
})();

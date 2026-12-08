const postgres = require("postgres");
(async () => {
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const r = await sql`select status from jobs where job_id=${process.env.JOB}`;
  await sql.end();
  console.log(r[0] ? r[0].status : "missing");
})().catch(() => {});

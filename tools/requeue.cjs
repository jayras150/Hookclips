const postgres = require("postgres");
(async () => {
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  await sql`update jobs set status='queued', error=null where job_id=${process.env.JOB}`;
  await sql`delete from instances where job_id=${process.env.JOB}`;
  await sql.end();
  console.log("requeued " + process.env.JOB);
})().catch((e) => console.log("error " + e.message));

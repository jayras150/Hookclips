const postgres = require("postgres");
const API = "https://console.vast.ai/api/v0";
(async () => {
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const rows = await sql`select vast_instance_id from instances where job_id=${process.env.JOB} order by created_at desc limit 1`;
  await sql.end();
  const id = rows[0] && rows[0].vast_instance_id;
  if (!id) return console.log("noneinstance - - -");
  const h = { Authorization: "Bearer " + process.env.VAST_API_KEY };
  let inst = (await (await fetch(`${API}/instances/${id}/`, { headers: h })).json()).instances;
  if (Array.isArray(inst)) inst = inst[0];
  if (!inst) {
    const list = (await (await fetch(`${API}/instances/?limit=100`, { headers: h })).json()).instances || [];
    inst = list.find((x) => String(x.id) === String(id));
  }
  if (!inst) return console.log("gone - - " + id);
  const p = inst.ports && inst.ports["22/tcp"] && inst.ports["22/tcp"][0];
  const port = (p && p.HostPort) || inst.ssh_port || "";
  console.log((inst.actual_status || "?") + " " + (inst.public_ipaddr || "") + " " + port + " " + id);
})().catch((e) => console.log("error " + e.message));

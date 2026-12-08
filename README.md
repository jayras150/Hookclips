# hookclip

Automated video editing, one job per user, one GPU instance per job.

```
browser (selects + buttons)
   |  Clerk session
   v
backend API (Node 22)  --Postgres (Supabase)-->  jobs / events / instances
   |  rents                       ^
   v                              | HMAC callbacks
Vast.ai instance  ->  yt-dlp  ->  ffmpeg-skill steps  ->  S3 (presigned)
   |
   +-- destroyed by the backend when the job reaches a terminal state
```

The GPU worker never holds a cloud credential. It receives short-lived
presigned URLs for the input and each output, and reports progress back over
HMAC-signed, job-scoped callback tokens.

## Quick start

```powershell
Copy-Item .env.example .env   # then fill in the [...]
npm start                     # boot the API + runner  (http://127.0.0.1:8787)
npm test                      # unit + HTTP integration tests
npm run vet                   # UI <-> server <-> image <-> env contract gate
npm run e2e                   # real FFmpeg + real ffmpeg-skill run of the worker
```

Node 22.6+ and a Postgres 14+ database (Supabase works out of the box). The only
npm dependency is the [`postgres`](https://github.com/porsager/postgres) driver;
the S3 signer, the Clerk JWT verification, the HTTP server and the tests all use
Node built-ins.

```bash
npm install                   # one dependency: postgres
```

`migrate()` runs automatically on boot, so a fresh Supabase project needs no
manual SQL. Supabase: copy the **Transaction pooler**
connection string (port `6543`, `?sslmode=require`) into `DATABASE_URL`; the
driver reads TLS from the URL and uses `prepare: false` so the pooler is happy.

`.env` is loaded by every script through `--env-file-if-exists=.env`, so a
missing file is never an error.

The generated `.env` is a **local** profile: `RUNNER_ENABLED=0` (nothing can
rent a GPU) and `ALLOW_DEV_AUTH=1` (the API can be exercised with an
`x-dev-user-id` header before Clerk is wired up). Copy `.env.example` over it
before deploying.

## Configuration

The only hard requirement is `DATABASE_URL`: the API cannot serve a job without a
database. Everything else is optional, and each unconfigured capability announces
itself in the startup banner.

```
hookclip backend starting
  [ok]   Postgres
  [ok]   Clerk
  [ok]   Vast.ai
  [ok]   S3 storage
  [--]   Public base URL (configure with env)
```

A value that still looks like a `[...]` placeholder counts as **unconfigured**.

| variable | purpose |
| --- | --- |
| `CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` | Clerk frontend / backend keys |
| `CLERK_CDN_URL` | origin serving `clerk.browser.js`; substituted into `index.html` and added to the CSP |
| `CLERK_ISSUER` | expected `iss`; derived from the publishable key when that is a real `pk_…` |
| `CLERK_AUTHORIZED_PARTY` | expected `azp` (your frontend origin) |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` | S3-compatible storage |
| `S3_REGION` / `S3_PATH_STYLE` | signing region, path-style addressing (**on** unless set to `false`) |
| `PUBLIC_BASE_URL` | the URL the GPU instance calls back to |
| `WORKER_IMAGE` | the Vast.ai image ref to rent. Defaults to a **plain public** `nvidia/cuda:12.4.1-runtime-ubuntu22.04`: the bootstrap provisions python3, curl, FFmpeg, yt-dlp and ffmpeg-skill itself, so no private registry is required. Point it at your own pushed `worker/Dockerfile` only if you want a faster first boot |
| `WORKER_CALLBACK_SECRET` | HMAC key for worker callback tokens |
| `VAST_API_KEY` | Vast.ai API token |
| `DATABASE_URL` | Postgres connection string (Supabase transaction pooler, `?sslmode=require`) |
| `TEST_DATABASE_URL` | optional separate database for `npm test` / smoke; falls back to `DATABASE_URL` |
| `HOST` / `PORT` | listen address, port |
| `RUNNER_ENABLED=0` | run the API only and never rent a GPU |
| `ALLOW_DEV_AUTH` | **development only.** Trusts an `x-dev-user-id` header |

GPU rental is governed by the eight `WORKER_*` settings below. They are the only
code that decides how much money a job may cost.

| variable | default | meaning |
| --- | --- | --- |
| `WORKER_GPUS` | `any` | `any`/empty accepts every GPU; a comma list (`RTX_4090,A100`) restricts `gpu_name` |
| `WORKER_MAX_PRICE` | `0.13` | **inclusive** ceiling, USD/hour, on `dph_total` |
| `WORKER_MIN_CPU_CORES` | `8` | `cpu_cores >= 8` |
| `WORKER_MIN_DISK_GB` | `40` | `disk_space >= 40` GB |
| `WORKER_MIN_INET_UP` | `300` | `inet_up >= 300` Mbps |
| `WORKER_MIN_INET_DOWN` | `300` | `inet_down >= 300` Mbps |
| `WORKER_MIN_RELIABILITY` | `0.95` | `reliability >= 0.95` |
| `WORKER_MIN_CUDA` | `13.1` | `cuda_max_good >= 13.1`; below it the host's driver refuses ffmpeg's NVENC and the encode silently runs on the CPU |
| `WORKER_MAX_ATTEMPTS` | `3` | failed hosts before the job gives up |

`WORKER_DISK_GB`, `WORKER_JOB_TIMEOUT_MS`, `WORKER_BOOT_TIMEOUT_MS`,
`WORKER_PRESIGN_TTL` and `RUNNER_TICK_MS` are tuning knobs with defaults in
`src/runner.ts`; `VAST_API_BASE` defaults in `src/vast.ts`.

### Cheapest instance first, never the comfortable one

`searchOffers()` sorts by `dph_total` ascending and the runner takes **the first
offer of the sorted list**, so the first rental of a job is always the cheapest
machine that clears every filter above — not the fastest, not the best value per
dollar. Value-per-dollar sorts (`dlperf_per_dphtotal`, the CLI's default `score`)
are deliberately not used: they pick an expensive card and divide, which is
exactly the behaviour being avoided.

Two things make that ordering trustworthy:

- **The ceiling is enforced twice.** It is sent as `dph_total: {lte: …}` *and*
  re-checked and re-sorted client-side, because a server that silently ignores an
  unknown filter key would otherwise rent over budget.
- **An offer is dropped when it has no numeric id or no price.** A result the
  runner cannot verify or price is unusable, not cheap.

When a host dies, `pickOffers()` skips only the offers this **job** has already
rented and lost, recorded in `job_offer_attempts`. So a retry climbs exactly one
rung of the price ladder rather than re-renting the same dead machine. The
memory is per `(job_id, offer_id)` in the `job_offer_attempts` table, so it
survives a backend restart
and never leaks between jobs or between users — one user's burnt host does not
raise another user's price.

### A dead listing is not a failed attempt

The cheapest rungs are also the ones that churn: Vast answers `410 no_such_ask`
when an offer was rented by someone else or withdrawn between the search and the
`PUT /api/v0/asks/<id>/`. Treating that as a failure wasted `WORKER_MAX_ATTEMPTS`
on three listings that were never machines, and failed a job the next rung would
have run.

So `rent()` walks the whole ladder **inside one attempt**. A `410`/`404`/`400`
(`GONE_ASK_STATUSES`) marks that offer as gone via `rejectOffer()` and the loop
immediately tries the next-cheapest host; no attempt is spent, and the operator
sees `offer N was already taken; trying the next cheapest`. Any *other* status is
a genuine refusal, stops the ladder and rethrows into the normal retry path.

Only when **every** rung is stale does one attempt get spent — and that error is
deliberately **not** `fatal`, because a fresh search lists a different set of
offers. Contrast `pickOffers()` returning nothing at all: that means no host
exists under `WORKER_MAX_PRICE` with these filters, which is fatal, since
retrying cannot change it. `test/runner.test.ts` locks all three cases.
`WORKER_JOB_TIMEOUT_MS`, `WORKER_BOOT_TIMEOUT_MS`, `WORKER_PRESIGN_TTL`,
`RUNNER_TICK_MS` and `VAST_API_BASE` have defaults in `src/runner.ts` and
`src/vast.ts`.

`.env.example` documents every one of them with its default and the reason it
exists. Five settings are **worker-side only** and must not appear in the
backend's `.env` — `HOOKCLIP_WORKDIR`, `HOOKCLIP_ALLOW_HTTP`,
`HOOKCLIP_STEP_TIMEOUT`, `HOOKCLIP_MAX_SOURCE_MB` and `FFMPEG_SKILL_DIR`. They
are set on the instance (or provisioned at boot); `npm run vet` fails if
`src/runner.ts` starts setting one, because that would move deployment
configuration into per-job code.

### Bootstrapping needs no prebuilt image

`worker/Dockerfile` still builds a fully-baked image, but it is **optional**. The
instance-side chain provisions whatever the rented image lacks, so the plain
public base works:

- `buildOnstart()` (`src/vast.ts`) runs first, is capped at 4048 chars, and
  emits a tiny shell that owns its workdir, falls back to `/tmp` when the log is
  not writable, installs `curl` only if it is missing, and then fetches the real
  bootstrap from `GET /api/worker/:jobId/bootstrap`.
- The bootstrap (`BOOTSTRAP_SH()` in `src/api/router.ts`) installs each missing
  package **one at a time** — a single bad name would otherwise abort the whole
  `apt-get` transaction — unpacks BtbN FFmpeg 9.1, installs `yt-dlp` via
  write-to-`/tmp`-then-`mv` (a non-root write into `/usr/local/bin` fails), and
  clones `ffmpeg-skill`.
- It then downloads the manifest and the runner from
  `GET /api/worker/:jobId/{manifest,runner}` and executes
  `python3 run_job.py manifest.json`. `run_job.py` is stdlib-only, so nothing has
  to be packaged on the worker.

(`HOOKCLIP_JOB_ID` and `HOOKCLIP_MANIFEST_URL` are also not in `.env`: the
backend injects them per job, and the worker refuses a manifest whose job id
does not match its own.)

### The UI is a template, not a static file

`web/index.html` ships with `[CLERK_PUBLISHABLE_KEY]` and `[CLERK_CDN_URL]`
placeholders. `GET /` substitutes the configured values and adds the CDN origin
to `script-src`; with no `CLERK_CDN_URL` the defaults are Clerk's own hosts.
Baking these into the file would mean editing HTML to deploy, and the checked-in
copy would silently drift from whatever the process is actually configured with.
An `http:` CDN is rejected rather than trusted — it is stripped from the CSP.

### The runner refuses to start on placeholder config

Renting a GPU is the only action here that costs money, so `src/main.ts`
validates the eight settings it cannot invent before the first tick. Missing
ones are printed by name; the HTTP API stays up (it is useful alone and fails
those requests explicitly). This is deliberate: an unset `VAST_API_KEY` that
fell through to a request would otherwise rent hardware under a literal
`[VAST_API_KEY]` bearer token.

## Layout

| path | role |
| --- | --- |
| `src/steps.ts` | the security boundary: allow-lists UI tokens into typed steps, builds argv |
| `src/api/router.ts` | every browser + worker route, the upload reservation flow, `BOOTSTRAP_SH` |
| `src/store.ts` | Postgres persistence; ownership is enforced **in SQL** |
| `src/auth.ts` | Clerk JWKS verification (cookie or bearer) |
| `src/runner.ts` | per-job state machine that rents, polls and destroys instances |
| `src/vast.ts` | Vast.ai CRUD, retry/backoff, `buildOnstart()` |
| `src/storage.ts` | SigV4 presigning with `node:crypto` only |
| `src/worker/run_job.py` | in-instance runner: fetch manifest, download, run steps, upload |
| `worker/Dockerfile` | CUDA + static FFmpeg (NVENC) + `yt-dlp` + `ffmpeg-skill` |
| `web/` | the UI: one `<select>` per editing decision, no raw FFmpeg |
| `test/pghelper.ts` | per-fixture throwaway `test_<uuid>` schema, dropped on teardown |
| `tools/vet.ts` | fails the build when the UI, server, image and env drift apart |
| `.env.example` | every setting, with its default and why it exists |

## Isolation model

- `user_id` comes only from a verified Clerk JWT `sub`.
- `job_id` is server-generated, unless the client names an id it already holds
  an **upload reservation** for (needed so a presigned upload lands under the
  same prefix as the job that will consume it).
- Every S3 key is derived server-side: `users/{user_id}/jobs/{job_id}/…`.
- A job belonging to another user returns **404, not 403** — the API does not
  confirm that a foreign id exists.
- FFmpeg arguments are passed as separate argv elements and spawned without a
  shell. The backend never emits a real path: steps carry `@{in}` / `@{out}` /
  `@{staged}` tokens that the worker substitutes inside its own sandbox.
- Ownership is a `WHERE user_id = … AND job_id = …` predicate, so it cannot be
  forgotten in a handler: a missing clause returns `null`, not a foreign row.
- Jobs read and write a Postgres schema pinned through the driver's
  `search_path`. Tests therefore never see each other's data: `test/pghelper.ts`
  creates a throwaway `test_<uuid>` schema per fixture and drops it afterwards,
  which restores the `:memory:`-per-test behaviour the suite was written for.
- `appendEvent` takes a transaction-scoped advisory lock keyed on the job id
  before reading `MAX(seq)`. Postgres runs the default READ COMMITTED isolation,
  so without that lock two callbacks can compute the same next sequence number
  and one of them fails the primary key. The lock is per job, so unrelated jobs
  still append in parallel.

## Notes

- In a single-clip chain, "transition" is a fade (`fit.py --fade-in/--fade-out`).
  A true cross-dissolve needs `join.py`, which requires 2+ inputs; that is the
  documented multi-clip direction.
- `worker/Dockerfile` is not built here (no Docker in this environment); the
  worker logic it packages **is** exercised end-to-end by `npm run e2e`.
- Misconfiguration is reported by name, not guessed at. A server still holding
  `[S3_ENDPOINT]` answers `500 {"error":"storage_misconfigured"}` naming the four
  S3 settings it is missing, rather than a bare `internal_error`.
- Local auth without Clerk: `ALLOW_DEV_AUTH=1` plus an `x-dev-user-id: user_...`
  header. `x-dev-user` is accepted as a legacy spelling. Both are refused under
  `NODE_ENV=production`.
- Supabase setup is one line: paste the **Transaction pooler** connection string
  (port `6543`, `?sslmode=require`) into `DATABASE_URL`. Two settings make it
  work: the driver passes `prepare: false`, because pgbouncer in transaction mode
  cannot hold server-side prepared statements, and every table lives in one
  ordinary schema created by `migrate()` on boot. Use the pooler host, not
  `db.[PROJECT_REF].supabase.co:5432` — the direct host has a small connection cap.
- Local Postgres for development or tests (the untracked `.env` points here):
  ```powershell
  docker run -d --name hookclip-pg -e POSTGRES_PASSWORD=hookclip -e POSTGRES_DB=hookclip -p 55432:5432 postgres:16-alpine
  ```
  `npm test` and `tools/smoke.ts` then run against
  `postgresql://postgres:hookclip@127.0.0.1:55432/hookclip` and clean up after
  themselves. Each fixture opens its own `test_<uuid>` schema, so tests stay
  order-independent and never touch application tables.
- With neither `DATABASE_URL` nor `TEST_DATABASE_URL` set, the store tests do not
  pretend to pass: they report `# SKIP TEST_DATABASE_URL (or DATABASE_URL) is not
  set …` and the remaining pure-logic tests still run. `tools/smoke.ts` prints the
  same reason and skips only its runner section.



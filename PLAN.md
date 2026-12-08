# PLAN: UI Refresh HookClip

> Catatan 2026-12-07: Fase "Desain", "Pengerjaan paralel", dan "Verifikasi &
> integrasi" di bawah adalah siklus refresh UI lama (`web/`) yang sudah selesai
> dan di-deploy (lihat Verification Log). Siklus itu tidak dilanjutkan; penggantinya
> adalah fase "Migrasi UI ke Next.js" di bagian bawah file ini.

- [x] Persiapan (selesai)
  - [x] Verifikasi workspace root: `/c/dev/hookclip` (bukan git repo)
  - [x] Cek skill: ui-ux-pro-max, ui-styling, design dipakai untuk sistem desain
  - [x] graphify update `.` selesai (5352 nodes); baca graph report, cari modul `web/`
  - [x] Baca `web/index.html`, `web/app.css`, `web/app.js`
  - [x] Baca batasan teknis: CSP di `src/api/router.ts`, `tools/vet.ts`, `test/api.test.ts`
  - [x] Baseline: `npm test` 87/87 pass; `node --check web/app.js` OK

- [ ] Desain: sistem visual keputusan (Antara Agent)
  - [x] Hasil search ui-ux-pro-max: Dark Mode (OLED) + video pink (#EC4899) + timeline blue (#2563EB), Inter
  - [x] Constraint: tidak ada `font-src` di CSP -> tidak boleh Google Fonts / eksternal; pakai font stack sistem (`Inter` kalau ada di OS)
  - [x] Constraint: tidak ada emoji sebagai ikon -> SVG inline saja
  - [x] Pelengkap: 44px target sentuh, focus ring 2px accent, `prefers-reduced-motion`, kontras 4.5:1, responsive 375px
  - [ ] Tulis kontrak class/ID yang dipakai 3 agent (lihat bagian "Kontrak file")

- [ ] Pengerjaan paralel (3 sub-agent, kepemilikan file terpisah)
  - [ ] Agent 1 (web/index.html): struktur + ikon SVG + copy
  - [ ] Agent 2 (web/app.css): desain token, dark/light, responsif, aksesibilitas
  - [ ] Agent 3 (web/app.js): markup job list, status, empty state (logika tetap)

- [ ] Verifikasi & integrasi
  - [ ] `node --check web/app.js` + `bash -n` (jika ada skrip)
  - [ ] `npm run vet`
  - [ ] `npm test`
  - [ ] Cek render/responif (screenshot headless kalau tersedia; kalau tidak, review statis + logika DOM)
  - [ ] `graphify update .`
  - [ ] Perbarui `PLAN.md` (verification log)

## Kontrak file (baca sebelum edit)

File yang boleh ditulis: **satu file per agent**, tidak menyentuh file lain.
Tidak boleh menambah file baru di `web/` (server hanya menyajikan allow-list 3 file).

| Agent | File |
|---|---|
| 1 | `web/index.html` |
| 2 | `web/app.css` |
| 3 | `web/app.js` |

### Id yang wajib tetap ada di `web/index.html`
`gate`, `gate-note`, `clerk-signin`, `app`, `who`, `signout`, `source-kind`, `source-url`,
`source-upload`, `url-input`, `file-input`, `upload-status`, `opt-trim-preset`, `opt-trim-start`,
`opt-trim-end`, `opt-aspect`, `opt-fit`, `opt-look`, `opt-audio`, `opt-graphics`,
`opt-graphics-title`, `opt-captions`, `opt-transition`, `opt-speed`, `opt-quality`, `opt-deliver`,
`opt-gpu`, `start`, `reset`, `form-status`, `jobs`

### Aturan yang membuat `npm run vet` / test tetap hijau
- `<select id=...>` tidak boleh ditambah/dihapus; `value` pada `<option>` tidak boleh berubah.
- Tidak boleh ada `<textarea>`; harus ada `<select` (test static UI).
- `web/app.js` harus memakai `$("id")` eksplisit untuk setiap select kecuali `source-kind`
  (test "wires every editing select"); jangan diganti loop.
- Blok `const TOKENS = {...}` harus tetap persis terbaca regex `/const TOKENS = \{([\s\S]*?)\n\};/`.
- `#jobs` harus elemen container (`innerHTML` + `appendChild`).
- CSS wajib punya `[hidden] { display: none !important; }`.
- Tag `<script>` Clerk di `<head>` jangan diubah (placeholder `[CLERK_CDN_URL]` / `[CLERK_PUBLISHABLE_KEY]` disubstitusi server dan dicek test).

### Inventaris class final (jangan buat nama lain)
- Umum: `.sr-only`, `.icon`
- Gate: `.gate`, `.gate-card`, `.gate-brand`, `.gate-title`, `.gate-sub`, `.gate-note`
- Bingkai: `.shell`, `.topbar`, `.brand`, `.brand-mark`, `.brand-name`, `.brand-tag`,
  `.topbar-right`, `.who`, `.layout`, `.col-main`, `.col-side`
- Kartu: `.card`, `.card-head`, `.card-title`, `.card-sub`, `.step-chip`, `.card-body`
- Form: `.row`, `.field`, `.field--grow`, `.field-label`, `.hint`, `.control`, `.file-control`,
  `.actions`, `.status-note`
- Tombol: `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-sm`, `.is-busy`
- Pekerjaan: `.jobs`, `.job`, `.job-head`, `.job-id`, `.badge`, `.job-meta`,
  `.job-progress`, `.job-progress-bar`, `.is-indeterminate`, `.job-error`, `.job-actions`,
  `.job--empty`, `.empty-title`, `.empty-sub`
- Modifier status pada job & badge: `queued`, `provisioning`, `running`, `succeeded`, `failed`,
  `canceled` (persis nama status server)
- `status-note` state: `[data-state="pending"|"ok"|"error"]`

### Markup job list yang dihasilkan `web/app.js` (CSS wajib gaya untuk ini)
`li.job.<status>` berisi:
- `.job-head` > `code.job-id` (8 char) + `span.badge.<status>` (label status)
- opsional `.job-progress` dengan `role="progressbar"`, `aria-valuemin/max/now`, dan
  `.job-progress-bar` (`style="--p:0..1"` di layer JS; CSS pakai `transform:scaleX(var(--p,0))`)
  atau kelas `.is-indeterminate` pada `.job-progress` saat total langkah belum diketahui
- `.job-meta` (ringkasan langkah)
- opsional `.job-error`
- `.job-actions` > `a.btn.btn-sm` (unduh) dan `button.btn.btn-sm.btn-ghost` (batalkan)
Kasus kosong: `li.job.job--empty` > `.empty-title` + `.empty-sub`.
Struktur: `ul#jobs.jobs` (app.js `appendChild` ke `el.jobs`).

### Token visual (dipakai CSS; HTML/JS cukup pakai class)
```
--bg:#0F172A  --panel:#192134  --panel-2:#1E2A42
--line:rgba(255,255,255,.08)  --line-strong:rgba(255,255,255,.14)
--text:#F8FAFC  --muted:#94A3B8
--primary:#EC4899  --on-primary:#14060D  --secondary:#DB2777
--accent:#2563EB  --ring:#EC4899
--ok:#22C55E  --warn:#F59E0B  --bad:#EF4444
```
Dark-only (`color-scheme: dark`), font stack `Inter, ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif`
tanpa impor eksternal. Radius 8/12/16/999. Spacing ritme 4/8. Target sentuh ≥44px di mobile.
`prefers-reduced-motion` dihormati. Tanpa animasi masuk pada `.job` (list di-render ulang tiap 3 detik).

## Fase Migrasi UI ke Next.js (2026-12-07)

### Keputusan arsitektur (jangan diubah tanpa alasan)
- Aplikasi baru di `ui/` (Next.js App Router, TypeScript, Tailwind v4, shadcn/ui,
  Magic UI). Frontend lama `web/` **tidak diubah** supaya `npm test` & `npm run vet`
  tetap hijau dan rollback tidak butuh rebuild.
- Backend tetap di `/opt/hookclip` (port 8787, systemd `hookclip`). Frontend baru
  di `/opt/hookclip-ui` (port 3000, systemd `hookclip-ui`, node dari
  `/opt/hookclip-runtime/bin/node` v22).
- Caddy: hanya blok `handle` fallback yang diarahkan ke `127.0.0.1:3000`;
  `/api/*`, `/web/*`, `/health`, `/mcp`, `/video/*` tetap ke 8787.
  Rollback = kembalikan satu baris Caddyfile dari backup.
- Autentikasi: `@clerk/nextjs` client-side (ClerkProvider, `<SignIn />`,
  `useAuth().getToken()`), token dikirim sebagai `Authorization: Bearer` ke
  `/api/*` same-origin. Tanpa middleware auth Clerk; `proxy.ts` hanya untuk CSP nonce.
- CSP: `proxy.ts` membuat nonce per request + `strict-dynamic`, mengizinkan
  Clerk FAPI (`https://clerk.hookclip.pro`) di `connect-src`/`img-src`/`worker-src`.

### Checklist
- [ ] 1. Audit & setup (Subagent 1)
  - [ ] Audit VPS: backup `web/` lama, catat Caddyfile & unit asli
  - [ ] Scaffold `ui/` (Next 16 App Router, TS, Tailwind, ESLint)
  - [ ] `shadcn init` + install Magic UI: theme-toggler, orbiting-circles,
        animated-beam, neon-gradient-card, border-beam, rainbow-button,
        bento-grid, animated-shiny-text (+ `motion`, `lucide-react`, `next-themes`)
  - [ ] ClerkProvider + globals.css token tema light/dark
- [x] 2. Desain & halaman (Subagent 2)
  - [x] `/` landing: hero (Orbiting Circles + Animated Beam), Bento Grid fitur,
        Neon Gradient Card + Border Beam, Rainbow Button CTA, theme toggler navbar
  - [x] `/dashboard`: port form editor (semua `id` & opsi `<select>` sama dengan
        `web/index.html`), upload presign, buat job, daftar job + polling 3 detik,
        progress, cancel, unduh
  - [x] `/sign-in` dengan `<SignIn />`; gate bila belum login
  - [x] `ui/lib/steps.ts` (buildSteps) + self-check `ui/lib/steps.test.ts`
- [x] 3. Build, verifikasi & deploy (Subagent 3)
  - [x] `npm run lint` + `npm run build` di VPS (exit 0)
  - [x] Upload sumber ke `/opt/hookclip-ui`, systemd `hookclip-ui` aktif
  - [x] Caddy fallback → 3000, `caddy validate` lalu reload
  - [x] Verifikasi: `/` 200 HTML Next, `/dashboard` 200, `/api/config` 200,
        aset `/_next/*` 200, rollback tersedia
  - [x] `graphify update .` + update log ini

### Backend API: DELETE /api/jobs/:id (Task G)
- [x] `store.deleteForUser(userId, jobId)` — hapus `upload_reservations` + `jobs` dalam satu transaksi (tabel anak lain `ON DELETE CASCADE`)
- [x] Handler `deleteJob` di `src/api/router.ts`: auth + 404 pola `cancelJob`, 409 `job_is_active` untuk status non-terminal
- [x] Route `DELETE /api/jobs/:jobId`
- [x] Tes `describe("delete")` di `test/api.test.ts` (hapus sukses, job user lain, job aktif)
- [ ] Verifikasi tes runtime tertahan: tunnel `127.0.0.1:55432` menolak password (`28P01`). Verifikasi statis lolos.

## Fase 2026-12-08: Kompaksi halaman dashboard + standarisasi border + deploy

> Konteks: file lokal `ui/` (23:47–23:52) lebih baru dari VPS (22:38–23:14) — ada
> perombakan lokal yang belum pernah di-deploy. Tugas ini menyelesaikan persiapan
> itu + standarisasi border "Your recipe" (`rounded-sm border border-border bg-card`)
> ke semua card, lalu deploy ke VPS.

### Checklist
- [ ] 1. Subagent Layout & Tombol `Render My Clips` — ringkas vertikal, tombol submit di paling bawah alur
- [ ] 2. Subagent Standarisasi Border — semua panel card = 1px `border border-border bg-card`, radius kecil, seperti "Your recipe"
- [ ] 3. Subagent Kompresi Ukuran Card — padding/dimensi internal lebih kecil, tanpa overflow/grid rusak
- [ ] 4. Integrasi — `tsc`, `eslint .`, `next build`, grep kontrak id 18×/1×
- [ ] 5. Deploy ke VPS — backup, rsync, build, restart `hookclip-ui`, cek HTTPS
- [ ] 6. `graphify update .` + update Verification Log + catat rollback

### Verifikasi Lokal (sebelum subagent)
- [x] `npx tsc --noEmit` → 0
- [x] `npx eslint app/dashboard/page.tsx components/dashboard components/clips` → 0
- [x] `npx next build` → 0 (11 rute)
- [x] Local preview `127.0.0.1:3101` → `/dashboard` 200 (gate sign-in; Clerk session tidak tersedia)
- [x] VPS `hookclip-ui` active, port 3000 200, backup `/root/backups/hookclip-ui-layout-20261207/src-20261207-154524.tar.gz`
- [x] Local vs VPS: 8 file dashboard/clips lokal lebih baru (belum di-deploy)

### Aturan file (saling lepas)
| Subagent | Boleh tulis | Jangan sentuh |
|---|---|---|
| 1 Layout | `ui/app/dashboard/page.tsx` (hanya header `gap-6→4`, main `gap-6→4`, kartu Source padding) | file lain |
| 2 Border | `ui/components/ui/magic-card.tsx` + wrapper cards (`job-card.tsx`, `clips-tab.tsx`, panel Clips di `page.tsx`, `stat-tiles.tsx`) | padding/gap |
| 3 Density | `form-fields.tsx`, `option-grid.tsx`, `subtitle-styles.tsx`, `job-card.tsx` (padding saja), `page.tsx` (padding saja) | class border/rounded |

Pola target border (sama persis semua panel):
`rounded-sm border border-border bg-card` + `BorderBeam`/`ShineBorder` terakhir,
tanpa `border-0`, tanpa `border-border/60`, tanpa `MagicCard` dengan border.

### Risiko yang harus dicatat
- Browser MCP tidak punya sesi Clerk → halaman dashboard tampil gate sign-in.
  Verifikasi visual terbatas shell unauthenticated; tidak bisa klik tombol submit.
  Catat di Verification Log.

## Verification Log

- 2026-12-07 — Task G (DELETE /api/jobs/:id). File diubah: `src/store.ts` (method
  `deleteForUser` di interface + impl; transaksi hapus `upload_reservations` lalu `jobs`
  `RETURNING job_id`), `src/api/router.ts` (handler `deleteJob` + import `TERMINAL_STATUSES`
  + route `DELETE`), `test/api.test.ts` (blok `describe("delete")` 3 kasus).
  Verifikasi: proyek tak punya TypeScript (`npx tsc` bukan compiler) sehingga `--noEmit`
  tidak tersedia; `node --experimental-strip-types -e import('./src/api/router.ts')` →
  `router loads` (exit 0); `import('./src/store.ts')` → `store loads function` (exit 0).
  `node --test test/api.test.ts` **gagal di before-hook**: `password authentication failed
  for user "postgres"` (`28P01`) pada tunnel `127.0.0.1:55432`; port LISTENING tapi
  kredensial ditolak, jadi 0/54 lulus, 53 dibatalkan. Blocker lingkungan, bukan kode.

- 2026-12-07 — Redesain dashboard Next.js (Magic UI + shadcn/ui). File diubah:
  `ui/app/dashboard/page.tsx`; file baru `ui/components/dashboard/{form-fields,stat-tiles,job-card}.tsx`.
  Kontrak ID terjaga:
  `source-kind`, `opt-trim-preset`..`opt-gpu` (16 select/input) dicek 1× masing.
  Logika form/upload/submit/cancel/reload tidak diubah. Magic UI dipakai: `AnimatedShinyText`
  (label aksen), 2× `BorderBeam` (kartu sumber + panel submit), `StatTiles` (KPI dari `useJobs`),
  `JobCard`. Verifikasi: `npx eslint app/dashboard/page.tsx components/dashboard/` exit **0**;
  `npx next build` exit **0** (7 rute, `/dashboard` static). `graphify update .` → 6225 node.

- 2026-12-07 — Subagen Navbar + profil + root layout (Next.js). File diubah:
  `ui/components/site/navbar.tsx` (logo `HOOKCLIP.png` + wordmark `AnimatedShinyText`,
  label Inggris, `RainbowButton` Sign in, `<UserButton userProfileMode="navigation"
  userProfileUrl="/user-profile" />`), baru `ui/app/user-profile/page.tsx`
  (`<UserProfile routing="hash" />`), `ui/app/layout.tsx` (`lang="en"`, metadata Inggris).
  Catatan: `afterSignOutUrl` tidak ada di `UserButtonProps` @clerk/nextjs 7.12.2 (dicek
  `@clerk/shared/dist/types/clerk.d.mts`), jadi tidak dipakai. Verifikasi:
  `npx eslint` 3 file exit **0**; `npx tsc --noEmit` exit **0**; `graphify update .` → 6265 node.

- 2026-12-07 — Subagen 3 (build + deploy VPS, zero-downtime): arsip `ui/` (tanpa
  `node_modules`/`.next`/env) → `/opt/hookclip-ui` (chown hookclip:hookclip);
  `/opt/hookclip-ui/.env` 600 dari `CLERK_PUBLISHABLE_KEY` backend.
  `npm ci` 605 paket **6s** exit 0; `npm run build` exit 0 (7 rute); `npm run lint`
  exit 0. Unit `hookclip-ui.service` (hardening sama dengan backend +
  `ReadWritePaths=-/opt/hookclip-ui/.next/cache`) `active`/`enabled`, ready 101ms.
  Caddy diff: hanya `reverse_proxy 127.0.0.1:8787`→`3000` pada `handle` fallback
  (+1 komentar); `caddy validate` Valid, `caddy reload` exit 0. Cek publik (HTTPS):
  `/` `/dashboard` `/sign-in` `/sign-up` `/api/config` `/web/app.js` semua **200**,
  `/_next/static/*` 200, CSP + `frame-ancestors 'none'` ada, title
  `HookClip — Editor Video Otomatis`, Clerk markup di `/sign-in`. `/health` 404 juga
  langsung di backend (blok Caddy tidak disentuh; bukan regresi). Backup:
  `/root/backups/hookclip-ui-migration-20261207/Caddyfile.pre-ui-switch`.

- 2026-12-07 — Subagen 2 (landing + dashboard + auth): `ui/npm run lint` exit 0;
  `ui/npm run build` exit 0 (rute `/`, `/dashboard`, `/sign-in/[[...rest]]`,
  `/sign-up/[[...rest]]`); `node --experimental-strip-types --test lib/steps.test.ts`
  11/11 pass. File: `ui/app/page.tsx`, `ui/app/dashboard/page.tsx`,
  `ui/components/site/{navbar,pipeline,features}.tsx`, `ui/hooks/use-jobs.ts`,
  `ui/app/sign-{in,up}/[[...rest]]/page.tsx`, tambahan guard reduced-motion di
  `ui/app/globals.css`. `graphify update .` di root (5685 node) memuat file baru.

- 2026-12-06 — Deploy live: `hookclip.pro` (HTTPS) → VPS 209.94.60.207 Caddy (TLS cert
  lama dipakai) → systemd `hookclip` (Node 22 `--experimental-strip-types`, port 8787) →
  Postgres 16 container. openshorts containers dimatikan (`docker compose down`, volumes
  dipertahankan untuk rollback).
- 2026-12-06 — Verifikasi: `curl https://hookclip.pro/api/config` → 200
  `{"clerk_publishable_key":"pk_live_Y2xlcmsuaG9va2NsaXAucHJvJA",...}`; `/` dan
  `/web/app.js` → 200; `http://hookclip.pro/` → 301 ke https; bootstrap worker
  (`/api/worker/<job>/bootstrap?token=`) → 200; runner asset → 200.
- 2026-12-06 — Cek halaman: `npm run vet` PASSED; `node --check web/app.js` OK.
  `npm test` **100/100 pass, 0 fail, 0 skipped** (exit 0) dengan
  `TEST_DATABASE_URL` menuju Postgres VPS via tunnel SSH 127.0.0.1:55432.
- 2026-12-06 — Perbaikan `web/app.js`: `boot()` tanpa try/catch membuat halaman
  kosong saat Clerk gagal; ditambah catch + pesan gate. `npm run vet` tetap PASSED.

## Fase Bugfix: Worker tidak pernah menyelesaikan job (2026-12-07)

### Root cause (terverifikasi dari bootstrap.log + worker.log di S3, job e88c214d)
- Worker berjalan di instance, tapi SEMUA HTTP callback ke `https://hookclip.pro` memakai
  `urllib.request` dengan User-Agent default `Python-urllib/3.x`. Cloudflare di depan VPS
  memblokir UA itu dengan **403 Forbidden** (bot protection), terbukti: `curl -A "Python-urllib/3.10"`
  → 403, sedangkan UA lain → 204. Akibatnya `finish_url`/`progress_url`/`artifact_url` tidak
  pernah sampai, backend menunggu `awaitTerminal` sampai job dibatalkan.
- Efek samping: `run_job.py` menelan error HTTP dari `finish()` (`except URLError: pass`), jadi
  kegagalan callback tidak terlihat sama sekali.
- Pekerjaan bootstrap sendiri berhasil: ffmpeg 9.1, yt-dlp, ffmpeg-skill terpasang.

### Checklist
- [ ] 1. `src/worker/run_job.py`: set `User-Agent: HookClip-Worker/1.0` di setiap request + log error callback
- [ ] 2. `src/api/router.ts`: pastikan respons worker route tidak memakai header yang memicu blokir; ulik minimal
- [ ] 3. Test: unit test Python yang membuktikan UA dikirim; test Node untuk bootstrap/manifest URL integrity
- [ ] 4. `npm test` hijau (dengan tunnel DB 127.0.0.1:55433) + `npm run vet`
- [ ] 5. `graphify update .`
- [ ] 6. Update Verification Log

### Verification Log
- [x] 1. `src/worker/run_job.py`: `USER_AGENT = "HookClip-Worker/1.0"` pada keempat situs `urllib.request.Request`
      (GET manifest, POST progress, POST finish, PUT upload, artifact beacon); `finish()` retry 3x + stderr keras,
      beacon progress/artifact kini melaporkan error ke stderr (tidak lagi ditelan), ditambah beacon awal
      "fetching source" agar worker mati vs download lambat bisa dibedakan.
- [x] 2. `src/api/router.ts`: import `stat` dari `node:fs/promises` (bug `ReferenceError` pada `GET /`).
- [x] 3. Test: `test/worker.test.ts` menjalankan `run_job.py` nyata terhadap stub lokal dan meng-assert UA
      `HookClip-Worker/1.0` di progress+finish serta status terminal benar-benar terkirim; `tools/vet.ts`
      menggagalkan build bila ada `Request(` tanpa User-Agent. Assert `clerk-js@5` yang basi diperbarui ke 6 + `@clerk/ui@1`.
- [x] 4. `npm test` + `npm run vet`.
- [x] 5. `graphify update .`.
- [x] 6. Verification log di bawah.

### Verification Log
- `curl -A "Python-urllib/3.10" https://hookclip.pro/api/worker/.../progress` → **403**; UA default urllib dari
  mesin ini juga 403. Dengan `HookClip-Worker/1.0` → **204**. Curl default (curl/8.x) → 204. Ini membuktikan
  Cloudflare memblokir berdasarkan UA, bukan rate limit atau token.
- `bootstrap.log` + `worker.log` S3 job e88c214d: provisioning sukses (ffmpeg 9.1, yt-dlp, ffmpeg-skill);
  kegagalan job berikutnya (YouTube 400) dilaporkan, tapi callback 403 tetap jadi penyebab job macet.
- `get /` sebelum fix: `ReferenceError: stat is not defined` → 500. Sesudah: 200.
- `npm run vet` → VET PASSED (termasuk "every worker request sends an explicit User-Agent").

## Fase 2026-12-07: Magic UI refresh + GPU + subtitle styles (5 sub-agent)

- [x] A. Tema: `--primary`/`--ring`/`--chart-1` violet (`oklch(.55 .18 270)`); `.rainbow-ring` conic-gradient + `@property --rainbow-angle` di `app/globals.css`; semua `#ec4899` di BorderBeam/AnimatedBeam dashboard dihapus
- [x] B. Navbar: PanelIcon dekoratif desktop dihapus; menu mobile tiap item dibungkus frame SVG (`MobileMenuFrame`, `vectorEffect="non-scaling-stroke"`)
- [x] C. Clips tab: `My renders` dipindah dari dashboard editor ke `RendersFeed` di dalam ClipsTab; `JobCard` pindah ke `components/clips/job-card.tsx` (+ tombol Delete); `useJobs.remove()`
- [x] D. Render flow: submit sukses auto `selectTab("clips")`; `ProcessingBeam` (Source→GPU→Output, 2 AnimatedBeam orange→violet) untuk job aktif
- [x] E. GPU: `run_job.py` probe NVENC + beacon `level:"warn"` saat fallback CPU; `workerProgress` menyimpan `warn` ke `job_events`; `--hw` sengaja dilepas untuk `prores`
- [x] F. Subtitle: 22 style (21 non-none) di `src/steps.ts` `CAPTION_TOKENS` + `CAPTION_STYLES` + legacy map (`clean/bold/karaoke`); mirror di `ui/lib/steps.ts` + `web/app.js` + `web/index.html`; `SubtitleStylePicker` (22 kartu preview 16:9)
- [x] G. `DELETE /api/jobs/:jobId` + `store.deleteForUser` (transaksi, 409 job aktif, 404 bukan pemilik) + tes

### Verification Log (2026-12-07)
- `npm run vet` → **VET PASSED** (UI vocabulary 22 caption token konsisten dengan `web/`)
- `ui: npx eslint .` → exit **0**; `npx tsc --noEmit` → exit **0**
- `node --test test/steps.test.ts` → **24/24 pass**
- `ui: npx next build` lokal & di VPS (Node v22.23.5) → sukses, 11 route
- Deploy: `hookclip` & `hookclip-ui` `active`; `https://hookclip.pro/dashboard` → **200**; `POST /api/jobs/x/retry` tanpa auth → **401**; `DELETE /api/jobs/x` tanpa auth → **401**
- Tidak dijalankan: `test/api.test.ts` (tunnel Postgres `127.0.0.1:55432` menolak password `28P01` — blocker lingkungan). Tes delete/retry belum teruji runtime.

## Fase 2026-12-07: Subtitle otomatis via Whisper GPU (Vast.ai)

- [x] A. `parseJobRequest` captions: `transcribe: true` menghapus wajib `srt_key`; spec lama tetap identik
- [x] B. `planJob`/`toCommand`: captions + transcribe → dua step (`transcribe` lalu `caption.py` dengan `@{staged}/auto.srt`); label `Transcribe (Whisper GPU)`
- [x] C. `src/worker/transcribe.py`: `Systran/faster-whisper-small`, `device="cuda"`, `float16`, tanpa fallback CPU (exit 2 import gagal, exit 3 CUDA gagal), VAD on, tulis SRT
- [x] D. `run_job.py`: step `transcribe` menjalankan `/opt/hookclip/transcribe.py`; staged download melewati `auto.srt`
- [x] E. Route `GET /api/worker/:jobId/transcriber` + unduhan di `BOOTSTRAP_SH`
- [x] F. `PROVISION_SH`: `pip3 install faster-whisper ctranslate2` (guard import) + prefetch model ke `/opt/hookclip/hf` (kegagalan = warning)
- [x] G. `npm run vet` tetap hijau; tidak ada env var baru

### Verification Log (2026-12-07)
- `python3 -m py_compile src/worker/run_job.py src/worker/transcribe.py` → exit **0**
- `node --test test/steps.test.ts` → **26/26 pass** (termasuk 2 tes transcribe baru)
- `npm run vet` → **VET PASSED**
- `bash -n` pada output `BOOTSTRAP_SH`/`PROVISION_SH` → exit **0**
- `node --test test/runner.test.ts test/worker.test.ts test/vast.test.ts` → **17/17 pass**; `test/api.test.ts`/`store.test.ts` butuh Postgres (blokir lingkungan, bukan regresi)
- Belum diuji: run nyata di instance Vast.ai dengan CUDA (butuh GPU fisik)

### Fase 2026-12-07 (2): layout horizontal, BorderBeam referensi, grid bg, Whisper GPU
- [x] Layout editor: form 3fr/2fr, kolom kiri `grid lg:grid-cols-2` (Source `lg:col-span-2`, opsi `lg:col-span-2 lg:grid-cols-2`), aside `lg:sticky lg:top-20`, header dipadatkan
- [x] BorderBeam sesuai referensi: `<BorderBeam duration={8} size={100} />` sebagai anak terakhir kartu `relative overflow-hidden rounded-2xl border bg-card`, tanpa ShineBorder & tanpa colorFrom/colorTo
- [x] Picker subtitle `grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))]`
- [x] `InteractiveGridPattern` full-page: `components/site/app-background.tsx`, dipasang pertama di `<body>` (`fixed inset-0 -z-10 pointer-events-none`)
- [x] Whisper GPU: `src/worker/transcribe.py` (Systran/faster-whisper-small, `device="cuda"`, `compute_type="float16"`, gagal keras tanpa CPU fallback); step `transcribe` + `captions.transcribe` di `src/steps.ts`; route `/api/worker/:jobId/transcriber`; provisioning idempotent + prefetch model ke `/opt/hookclip/hf`
- [x] UI: captions tanpa `.srt` mengirim `{preset, srt_key:null, transcribe:true}`; hint diperbarui
- [x] Gate: ui eslint/tsc/build 0; ui `lib/steps.test.ts` 11/11; backend `test/steps.test.ts` 26/26; `npm run vet` PASSED; py_compile OK
- [x] Deploy: `hookclip` + `hookclip-ui` active, `https://hookclip.pro/dashboard` 200
- Catatan: model belum pernah dijalankan di instance nyata — CUDA path belum teruji runtime.

## Fase 2026-12-07 (3): Kompak dashboard + standarisasi border + deploy

- [x] 1. Subagent Layout & Tombol `Render My Clips` — ringkas jarak vertikal, pindah tombol submit ke bagian paling bawah alur kerja. File: `ui/app/dashboard/page.tsx`
- [x] 2. Subagent Standarisasi Border — samakan seluruh card ke gaya card "Your recipe" (`rounded-2xl border border-border/60 bg-card`, 1px solid; hapus ShineBorder 1.5px di area dashboard). File: `form-fields.tsx`, `stat-tiles.tsx`, `clips-tab.tsx`, `job-card.tsx`, `page.tsx`
- [x] 3. Subagent Kompresi Ukuran Card — perkecil padding/gap/min-h internal tanpa merusak grid/responsif. File: `option-grid.tsx`, `subtitle-styles.tsx`, `job-card.tsx`, `clips-tab.tsx`, `renders-feed.tsx`, `form-fields.tsx`, `stat-tiles.tsx`, `page.tsx` (hanya class density)
- [x] 4. Integrasi — `npx tsc --noEmit`, `npx eslint .`, `npx next build` exit 0; cek tidak ada overflow/ID kontrak hilang; snapshot diff vs baseline
- [x] 5. Deploy — arsip `ui/` (tanpa node_modules/.next) → `/opt/hookclip-ui`, build di VPS, restart `hookclip-ui`, cek `/dashboard` 200 + aset `_next` 200
- [x] 6. `graphify update .` + update Verification Log + catat rollback

### Verification Log (Fase 2026-12-07 (3))
- 2026-12-07 — Integrasi 3 subagent (layout/tombol, border, density). File diubah:
  `ui/app/dashboard/page.tsx` (tombol submit pindah ke baris akhir form `lg:col-span-2`;
  main `gap-6→4`, header `p-5 sm:p-6→p-4 sm:p-5`, form/opsi/aside `gap-5→4`; panel Clips
  ShineBorder→card datar; `submitRef`→`recipeRef` untuk AnimatedBeam),
  `ui/components/dashboard/form-fields.tsx` (FieldGroup ShineBorder→`rounded-2xl border
  border-border/60 bg-card p-3.5 sm:p-4`), `stat-tiles.tsx` (ShineBorder→border datar,
  `min-h-100→88`, `p-4→p-3`), `option-grid.tsx` (`min-h-16→14`, `p-2.5→2`, `gap-2→1.5`),
  `subtitle-styles.tsx` (`p-1→p-0.5`, `gap-2→1.5`), `clips-tab.tsx` (`gap-6→5`,
  `p-3.5→p-3`), `job-card.tsx` (border pindah ke wrapper MagicCard, `p-3.5→p-3`),
  `renders-feed.tsx` (`gap-3→2.5`, empty `h-56→h-48`).
  Verifikasi lokal: `npx tsc --noEmit` **0**; `npx eslint .` **0**; `npx next build` **0**
  (11 rute). Kontrak: 18 id kontrol masing-masing **1×**; `type="submit"` **1**; `ShineBorder`
  di area dashboard **0**.
  Deploy: backup `/root/backups/hookclip-ui-layout-20261207/src-20261207-154524.tar.gz`;
  rsync sumber → `/opt/hookclip-ui` (md5 `page.tsx` lokal = VPS `6f5ab0ef…`); build di VPS
  (Node dari `/opt/hookclip-runtime`) sukses 11 rute; `systemctl restart hookclip-ui` →
  `active`. Cek: `127.0.0.1:3000/dashboard` **200**, `/` **200**, `https://hookclip.pro/dashboard`
  **200**, 6 chunk `_next/static/chunks/*.js` **200**, string "Render my clip" ada di bundle
  `1mobr1gu7wcfq.js`. `graphify update .` → 6379 nodes.
  Rollback: `tar xzf /root/backups/hookclip-ui-layout-20261207/src-20261207-154524.tar.gz -C /opt/hookclip-ui && systemctl restart hookclip-ui`.
  Belum diuji: tampilan visual di browser (tidak ada verifikasi screenshot; risiko: posisi
  AnimatedBeam source→panel resep perlu dilihat sekali di desktop; label 2 baris option card
  `min-h-14` sangat mepet).
- 2026-12-07 — Revisi "ke samping" (feedback user): board opsi jadi strip horizontal
  geser (`flex snap-x overflow-x-auto`, tiap FieldGroup `w-[22rem] shrink-0 snap-start`,
  5 kolom: Trim/Format/Style/Audio/Graphics); grid form `3fr/2fr` → `1fr/19rem` (aside
  resep tetap di kanan); kartu Source dipadatkan jadi 3 zona horizontal di `lg`
  (judul `lg:w-64`, toggle Upload/Link `lg:w-44` vertikal 2 baris, input `flex-1`,
  `py-6→py-3` pada file input). Picker caption: grid auto-fill → strip geser
  (`flex snap-x overflow-x-auto`), tiap kartu `w-14 shrink-0 snap-start` → tepat 5 kartu
  terlihat per layar dalam kolom 22rem. Verifikasi: `tsc` 0, `eslint .` 0, `next build` 0;
  md5 `page.tsx` & `subtitle-styles.tsx` lokal = VPS; build VPS OK; `hookclip-ui` active;
  `127.0.0.1:3000/dashboard` 200, `https://hookclip.pro/dashboard` 200. Rollback tetap
  pakai `/root/backups/hookclip-ui-layout-20261207/src-20261207-154524.tar.gz`.
- 2026-12-07 — Rombak total tata letak + responsive: header dashboard jadi 1 baris
  (`lg:flex-row lg:items-center lg:justify-between`), judul `text-xl/sm:text-2xl`, main
  `gap-3 sm:gap-4/p-3 sm:p-4`. Panel opsi kembali **grid** (bukan strip 22rem):
  `grid gap-3 sm:grid-cols-2` — kolom kiri otomatis lebar, tidak overflow di mobile.
  Source card: header+deskripsi & toggle Upload/Link satu baris `flex-wrap`, input `flex-1`
  (bukan `w-64/w-44` tetap). Form: aside resep hanya sejajar di `xl:grid-cols-[1fr_20rem]`,
  `lg:sticky` dihapus, CTA `lg:col-span-2` → setelah aside. Picker caption:
  `grid grid-cols-2 sm:grid-cols-5` (bukan strip 56px) — 5 kartu per baris tanpa geser,
  kartu `min-w-0`. Verifikasi: `tsc` 0, `eslint .` 0, `next build` 0; md5 lokal = VPS;
  build VPS OK; `hookclip-ui` active; `/`, `/dashboard`, `/sign-in` → 200; `graphify update .` OK.

## Fase 2026-12-08: Recipe tanpa card + grid opsi editor (deploy)
- [x] Recipe card dibuang; ringkasan dirender sebaris dengan tablist Editor/Clips (chip horizontal wrap), hanya saat tab `editor`
- [x] Reset pindah ke samping tombol Render; AnimatedBeam source→recipe + refs dihapus
- [x] Strip opsi `overflow-x-auto snap-x` → `grid gap-4 sm:grid-cols-2 xl:grid-cols-3`; `w-[18rem] shrink-0 snap-start` dihapus dari 5 FieldGroup
- [x] Verifikasi lokal: `tsc --noEmit` 0, `eslint app/dashboard/page.tsx` 0, `next build` 0 (11 rute)
- [x] Deploy VPS: backup `/root/backups/ui-pre-recipe-20261208.tgz`; arsip sumber (tanpa `.env*`, `node_modules`, `.next`) → `/opt/hookclip-ui`; build di VPS (Node v22.23.5) sukses 11 rute; `hookclip-ui` active; `127.0.0.1:3000/{,/dashboard,/sign-in}` 200; `https://hookclip.pro/dashboard` 200
- [x] Bundle check: "Render my clip" ada; heading "Your recipe" & class strip lama hilang; class grid baru ada; tombol Reset ada
- Rollback: `tar xzf /root/backups/ui-pre-recipe-20261208.tgz -C /opt/hookclip-ui && systemctl restart hookclip-ui`
- Belum diuji: tampilan visual setelah login (gate sign-in di dev lokal; tidak ada sesi Clerk)

## Fase 2026-12-08 (2): BorderBeam di semua card + gabung card opsi
- [x] `components/dashboard/form-fields.tsx`: FieldGroup jadi `relative overflow-hidden` + `<BorderBeam duration={8} size={100} />` sebagai anak terakhir (semua card opsi otomatis)
- [x] `app/dashboard/page.tsx`: Trim + Audio + Graphics digabung jadi satu card "Details" (`icon={SlidersHorizontal}`, sub-blok `kicker` + `border-t`); Format & Style tetap terpisah → grid 3 card
- [x] `components/dashboard/stat-tiles.tsx`: `relative overflow-hidden` + BorderBeam
- [x] `components/clips/clips-tab.tsx`: ProjectCard + BorderBeam
- [x] `components/clips/job-card.tsx`: JobCard + BorderBeam
- [x] `app/dashboard/page.tsx`: panel tab Clips + BorderBeam
- [x] Verifikasi: `tsc --noEmit` 0, `eslint app/dashboard components/dashboard components/clips` 0, `next build` 0 (11 rute)
- [x] Kontrak: 18 id kontrol masing-masing 1×, `type="submit"` 1×, 6 BorderBeam
- [x] Deploy: backup `/root/backups/ui-pre-beams-20261208.tgz`; build VPS OK; `hookclip-ui` active; `127.0.0.1:3000/{,/dashboard,/sign-in}` 200; `https://hookclip.pro/{,/dashboard}` 200
- [x] Bundle: "Details" ada, judul card lama (Trim/Audio/Graphics terpisah) hilang, 6 BorderBeam
- Rollback: `tar xzf /root/backups/ui-pre-beams-20261208.tgz -C /opt/hookclip-ui && systemctl restart hookclip-ui`

## Fase 2026-12-08 (3): Fix `whisper.load_model(fp16=...)` TypeError
- [x] `src/worker/transcribe.py`: hapus `fp16=` dari dua panggilan `whisper.load_model()` (baris 70, 76); `fp16` tetap hanya di `model.transcribe(...)` baris 79
- [x] Audit jalur fallback CPU: `ffmpeg-skill/scripts/_common/runner.py:3003-3025`, `decision.py:1000-1006`, `tools/fetchworker.cjs:13`; `router.ts:820` prefetch tetap `device='cpu'`
- [x] Verifikasi statis: kompilasi `transcribe.py` (py_compile) + `npm test` + `npm run vet`
- [x] Catat risiko: belum diuji dengan GPU nyata + model 1.5 GB

Verifikasi fase ini (2026-12-08): `python -m py_compile src/worker/transcribe.py` → exit 0;
AST check: `load_model(device, download_root)` di :66, `transcribe(fp16)` di :72/:77;
`node --test test/steps.test.ts test/runner.test.ts` → 32/32 pass; `npm run vet` → PASSED.
`npm test` penuh: 19 gagal karena Postgres lokal tidak jalan (ECONNREFUSED 127.0.0.1:55432),
bukan akibat perubahan ini. Belum diuji: eksekusi nyata GPU + model 1.5 GB.
- E2E (`npm run e2e`, 2026-12-08): PASSED setelah assertion beacon diperbaiki — `tools/verify_worker.py:337-343`
  mengharapkan 1 beacon/step, padahal `run_job.py:466` sengaja mengirim beacon "fetching source" lebih dulu.
  Assertion kini `len(steps)+1` + cek label pertama. Artifact 1080x1920, 7.00s, 2.82 MB; 2 negative case lolos.
- Transcribe diuji dengan stub `whisper`/`torch` bersignature asli (bukan GPU asli): jalur sukses exit 0
  (SRT 2 cue, cue kosong dibuang), fp16 ditolak → fp32 di GPU exit 0, tanpa CUDA → exit 3 tanpa output,
  transkrip kosong → exit 4 tanpa SRT. Negative control: bentuk panggilan lama memang TypeError.
- Belum diuji: GPU nyata + bobot 1.5 GB.

## Fase 2026-12-08 (4): Uji nyata Vast.ai — NVENC + Whisper GPU
- [x] Root cause job gagal: `has_nvenc()` memakai `ffmpeg ... | grep -q h264_nvenc`. `grep -q` keluar di
      match pertama → ffmpeg kena SIGPIPE (exit 141) → di bawah `set -o pipefail` pipeline dianggap gagal,
      sehingga build yang PUNYA NVENC dilaporkan "no h264_nvenc" dan provisioning `exit 1`. Deterministik,
      bukan tergantung GPU. Diperbaiki di `src/api/router.ts:762-766` (hitung pakai `grep -c`).
- [x] Deploy `transcribe.py` (fix `fp16=`) + `router.ts` ke VPS; md5 cocok.
- [x] Uji nyata: job `4a2eef36` di GTX 1660S → `NVENC ready: av1_nvenc, h264_nvenc, hevc_nvenc`,
      `transcribe: device=cuda`, `en (3 segments)`, `wrote 3 cue(s)`, export `h264_nvenc`, **succeeded**.
- [x] Regresi: `npm run vet` PASSED; test non-DB 44/44.

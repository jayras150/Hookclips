/**
 * Vast.ai REST client — full CRUD over GPU instances.
 *
 * Verified API facts encoded here:
 *   - Base URL: https://console.vast.ai , auth `Authorization: Bearer <key>`.
 *   - Create is `PUT /api/v0/asks/{offer_id}/` and the new instance id comes
 *     back as `new_contract`, NOT `id`.
 *   - `env` is a JSON *object*, and Docker `-p` port maps are keys in it.
 *   - Destroy is `DELETE /api/v0/instances/{id}` and is irreversible.
 *   - `onstart` is capped at 4048 characters, so ours is a tiny bootstrap that
 *     fetches the real job script from a presigned URL.
 *   - Status `exited` / `unknown` / `offline` NEVER become `running`; they are
 *     dead ends and must be destroyed + retried rather than polled forever.
 *   - 429 means throttled (`detail: "... threshold=4.5"`); retry with backoff.
 *
 * The `Transport` seam exists so the whole module is testable without a key.
 */

const DEFAULT_BASE = "https://console.vast.ai";

export type InstanceStatus =
  | null // provisioning; `running` has not been reached yet
  | "loading"
  | "running"
  | "stopped"
  | "frozen"
  | "exited"
  | "rebooting"
  | "unknown"
  | "offline";

/** Terminal-bad states: the machine will never serve this job. */
export const DEAD_STATUSES: ReadonlySet<InstanceStatus> = new Set<InstanceStatus>([
  "exited",
  "unknown",
  "offline",
]);

/**
 * Map a raw Vast offer onto `Offer`. Vast omits keys it has no data for, so
 * everything except `id`/`dph_total` is defensively read; an offer without a
 * price or id is unusable and dropped by the caller.
 */
function normaliseOffer(raw: Partial<Offer> | null | undefined): Offer | null {
  if (!raw || typeof raw.id !== "number" || typeof raw.dph_total !== "number") return null;
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    id: raw.id,
    gpu_name: typeof raw.gpu_name === "string" ? raw.gpu_name : "unknown",
    num_gpus: num(raw.num_gpus) ?? 1,
    dph_total: raw.dph_total,
    reliability: num(raw.reliability) ?? 0,
    geolocation: typeof raw.geolocation === "string" ? raw.geolocation : null,
    cuda_max_good: num(raw.cuda_max_good),
    cpu_cores: num(raw.cpu_cores),
    disk_space: num(raw.disk_space),
    inet_up: num(raw.inet_up),
    inet_down: num(raw.inet_down),
  };
}

export interface Offer {
  id: number;
  gpu_name: string;
  num_gpus: number;
  dph_total: number;
  reliability: number;
  geolocation: string | null;
  cuda_max_good: number | null;
  /** Vast returns null for a few fields on a handful of hosts — treat as unknown. */
  cpu_cores: number | null;
  disk_space: number | null;
  inet_up: number | null;
  inet_down: number | null;
}

export interface CreateInstanceRequest {
  offer_id: number;
  image: string;
  label: string;
  disk_gb: number;
  /** `ssh_direct` keeps a shell; `args` preserves the image entrypoint. */
  runtype: "ssh_direct" | "args" | "ssh_proxy" | "jupyter_direct";
  onstart: string;
  env: Record<string, string>;
  price_per_hour: number;
  args_str?: string;
}

export interface InstanceInfo {
  id: number;
  status: InstanceStatus;
  label: string | null;
  gpu_name: string | null;
  dph_total: number | null;
  actual_status: InstanceStatus;
  gpu_util: number | null;
  ssh_host: string | null;
  ssh_port: number | null;
}

export interface CommandResult {
  success: boolean;
  result_url?: string;
  writeable_path?: string;
  msg?: string;
}

export class VastError extends Error {
  readonly status: number;
  readonly detail: string;
  constructor(message: string, status: number, detail = "") {
    super(message);
    this.name = "VastError";
    this.status = status;
    this.detail = detail;
  }
  get retryable(): boolean {
    return this.status === 429 || this.status === 503 || this.status === 502;
  }
}

/** Injectable HTTP layer: `fetch` in production, a fake in tests. */
export type Transport = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; json: unknown }>;

export interface VastOptions {
  apiKey?: string;
  baseUrl?: string;
  transport?: Transport;
  /** Retry budget for 429/502/503. */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class VastClient {
  private readonly transport: Transport;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: VastOptions = {}) {
    const apiKey = opts.apiKey ?? process.env.VAST_API_KEY ?? "[VAST_API_KEY]";
    const baseUrl = (opts.baseUrl ?? process.env.VAST_API_BASE ?? DEFAULT_BASE).replace(/\/+$/, "");
    this.maxRetries = opts.maxRetries ?? 4;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

    this.transport =
      opts.transport ??
      (async (method, path, body) => {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await res.text();
        let json: unknown = null;
        try {
          json = text === "" ? null : JSON.parse(text);
        } catch {
          json = { raw: text.slice(0, 500) };
        }
        return { status: res.status, json };
      });
  }

  /** One request with backoff on the documented throttling responses. */
  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    let attempt = 0;
    let lastError: VastError | null = null;

    while (attempt <= this.maxRetries) {
      const { status, json } = await this.transport(method, path, body);
      if (status >= 200 && status < 300) return json;

      const detail =
        typeof json === "object" && json !== null
          ? String((json as Record<string, unknown>).detail ?? (json as Record<string, unknown>).msg ?? "")
          : "";
      lastError = new VastError(`vast ${method} ${path} failed with ${status}`, status, detail);

      if (!lastError.retryable || attempt === this.maxRetries) break;
      await this.sleep(Math.min(500 * 2 ** attempt, 8000));
      attempt += 1;
    }
    throw lastError!;
  }

  // -------------------------------------------------------------------------
  // Offers
  // -------------------------------------------------------------------------

  /**
   * Search rentable on-demand offers, cheapest first.
   *
   * The whole cost policy lives here: every hard filter the operator asked for
   * (price ceiling, CPU cores, host disk, network) is pushed into the request
   * body so Vast itself discards candidates, and `order` is `dph_total asc`, so
   * the returned list *is* the price ladder - index 0 is the cheapest host that
   * satisfies the filters. When a host dies, the caller walks to the next index
   * rather than jumping to an expensive machine.
   *
   * `gpuNames` empty means any GPU is acceptable.
   */
  async searchOffers(criteria: {
    gpuNames?: string[];
    minGpus?: number;
    minReliability?: number;
    maxPricePerHour?: number;
    minCpuCores?: number;
    minDiskGb?: number;
    minInetUpMbps?: number;
    minInetDownMbps?: number;
    limit?: number;
    /**
     * CUDA runtime the host's driver supports, as Vast reports it. The worker's
     * ffmpeg build links NVENC SDK 13.1, and a 13.0 host refuses it
     * ("Driver does not support the required nvenc API version"), silently
     * falling back to a CPU encode. 13.1 is the floor that actually works.
     */
    minCuda?: number;
  } = {}): Promise<Offer[]> {
    const gte = (v: number | undefined) => (typeof v === "number" && v > 0 ? { gte: v } : undefined);
    const body = {
      gpu_name: criteria.gpuNames?.length ? { in: criteria.gpuNames } : undefined,
      num_gpus: { gte: criteria.minGpus ?? 1 },
      reliability: { gte: criteria.minReliability ?? 0.95 },
      verified: { eq: true },
      rentable: { eq: true },
      type: "ondemand",
      // Inclusive ceiling. Belt-and-braces: the client-side filter below repeats
      // it, because a server that ignores an unknown key must not rent a GPU
      // over budget.
      dph_total: typeof criteria.maxPricePerHour === "number" ? { lte: criteria.maxPricePerHour } : undefined,
      cpu_cores: gte(criteria.minCpuCores),
      disk_space: gte(criteria.minDiskGb),
      inet_up: gte(criteria.minInetUpMbps),
      inet_down: gte(criteria.minInetDownMbps),
      cuda_max_good: gte(criteria.minCuda),
      order: [["dph_total", "asc"]],
      limit: Math.min(criteria.limit ?? 8, 50),
    };
    const json = (await this.call("POST", "/api/v0/bundles/", body)) as {
      offers?: Array<Partial<Offer>>;
    };
    const offers = (json.offers ?? []).map(normaliseOffer).filter((o): o is Offer => o !== null);
    const ceiling = criteria.maxPricePerHour;
    const filtered =
      typeof ceiling === "number" ? offers.filter((o) => o.dph_total <= ceiling) : offers;
    // Sorted here too: nothing guarantees the server honours `order`. The CUDA
    // floor is repeated for the same reason as the price ceiling.
    const cuda = criteria.minCuda;
    if (typeof cuda !== "number") return filtered.sort((a, b) => a.dph_total - b.dph_total);
    return filtered
      .filter((o) => typeof o.cuda_max_good === "number" && o.cuda_max_good >= cuda)
      .sort((a, b) => a.dph_total - b.dph_total);
  }

  // -------------------------------------------------------------------------
  // Create
  // -------------------------------------------------------------------------

  /**
   * Rent an instance. Returns the Vast instance id (`new_contract`).
   *
   * `onstart` is validated against the real 4048-character cap before the call,
   * so a too-long bootstrap fails locally instead of billing for a machine that
   * boots into an error.
   */
  async createInstance(req: CreateInstanceRequest): Promise<number> {
    if (req.onstart.length > 4048) {
      throw new VastError(
        `onstart is ${req.onstart.length} chars, over the 4048 limit`,
        400,
        "shrink the bootstrap; it should only fetch the real script",
      );
    }
    const json = (await this.call("PUT", `/api/v0/asks/${req.offer_id}/`, {
      image: req.image,
      label: req.label.slice(0, 1024),
      disk: req.disk_gb,
      runtype: req.runtype,
      target_state: "running",
      price: req.price_per_hour,
      env: req.env,
      onstart: req.onstart,
      args_str: req.args_str ?? "",
      cancel_unavail: true,
    })) as { success?: boolean; new_contract?: number; msg?: string };

    if (!json.success) {
      throw new VastError("vast refused the rental", 502, json.msg ?? "no detail");
    }
    if (typeof json.new_contract !== "number") {
      throw new VastError("vast did not return new_contract", 502, JSON.stringify(json).slice(0, 300));
    }
    return json.new_contract;
  }

  // -------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------

  async getInstance(id: number): Promise<InstanceInfo | null> {
    const json = (await this.call("GET", `/api/v0/instances/${id}`)) as
          | (Partial<InstanceInfo> & { instances?: Partial<InstanceInfo> | Record<string, Partial<InstanceInfo>> })
      | null;
    if (!json) return null;

        // The v0 endpoint returns the instance bare on some deploys and wrapped as
        // either `instances: {...}` or an id-keyed map on others. Accept all three;
        // guessing wrong here would strand a running GPU with nothing polling it.
        const wrapped = json.instances;
        const raw: Partial<InstanceInfo> | undefined =
          wrapped && !Array.isArray(wrapped) && typeof (wrapped as Record<string, unknown>)[String(id)] === "object"
            ? (wrapped as Record<string, Partial<InstanceInfo>>)[String(id)]
            : (wrapped as Partial<InstanceInfo> | undefined) ?? json;
        if (!raw || typeof raw.id !== "number") return null;
    return {
      id: raw.id,
      status: (raw.status ?? raw.actual_status ?? null) as InstanceStatus,
      actual_status: (raw.actual_status ?? raw.status ?? null) as InstanceStatus,
      label: raw.label ?? null,
      gpu_name: raw.gpu_name ?? null,
      dph_total: typeof raw.dph_total === "number" ? raw.dph_total : null,
      gpu_util: typeof raw.gpu_util === "number" ? raw.gpu_util : null,
      ssh_host: raw.ssh_host ?? null,
      ssh_port: typeof raw.ssh_port === "number" ? raw.ssh_port : null,
    };
  }

  /** All instances on the account; used by the orphan reaper. */
  async listInstances(): Promise<InstanceInfo[]> {
      // Vast rejects a flat `order_by=created_at_desc` with 400 "must be a list of
      // dicts"; the reaper depends on this call succeeding, so send nothing and
      // let the default order stand rather than lose orphan cleanup to a 400.
      const json = (await this.call("GET", "/api/v1/instances?limit=200")) as
      | { instances?: Array<Partial<InstanceInfo>> }
      | Array<Partial<InstanceInfo>>;
    const rows = Array.isArray(json) ? json : (json?.instances ?? []);
    return rows
      .filter((r): r is Partial<InstanceInfo> & { id: number } => typeof r.id === "number")
      .map((r) => ({
        id: r.id,
        status: (r.status ?? null) as InstanceStatus,
        actual_status: (r.actual_status ?? r.status ?? null) as InstanceStatus,
        label: r.label ?? null,
        gpu_name: r.gpu_name ?? null,
        dph_total: typeof r.dph_total === "number" ? r.dph_total : null,
        gpu_util: null,
        ssh_host: r.ssh_host ?? null,
        ssh_port: typeof r.ssh_port === "number" ? r.ssh_port : null,
      }));
  }

  /**
   * Poll until the instance is `running`. Detects the dead statuses early so a
   * broken host costs seconds rather than the full timeout.
   */
  async waitUntilRunning(
    id: number,
    opts: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
  ): Promise<InstanceInfo> {
    const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000;
    const intervalMs = opts.intervalMs ?? 5000;
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      if (opts.signal?.aborted) throw new VastError("instance wait aborted", 499);
      const info = await this.getInstance(id);

      if (!info) throw new VastError(`instance ${id} disappeared`, 404);
      if (info.actual_status === "running") return info;
      if (DEAD_STATUSES.has(info.actual_status)) {
        throw new VastError(
          `instance ${id} entered dead status '${info.actual_status}'`,
          410,
          "destroy and retry on another offer",
        );
      }
      if (Date.now() >= deadline) {
        throw new VastError(`instance ${id} not running after ${timeoutMs}ms`, 408, String(info.actual_status));
      }
      await this.sleep(intervalMs);
    }
  }

  // -------------------------------------------------------------------------
  // Update
  // -------------------------------------------------------------------------

  async setState(id: number, state: "running" | "stopped"): Promise<void> {
    await this.call("PUT", `/api/v0/instances/${id}`, { state });
  }

  async relabel(id: number, label: string): Promise<void> {
    await this.call("PUT", `/api/v0/instances/${id}`, { label: label.slice(0, 1024) });
  }

  // -------------------------------------------------------------------------
  // Destroy
  // -------------------------------------------------------------------------

  /**
   * Irreversibly destroy an instance. Safe to call twice: a 404 means someone
   * (the worker's own self-destruct, or the reaper) already got there.
   */
  async destroyInstance(id: number): Promise<{ destroyed: boolean; alreadyGone: boolean }> {
    try {
      const json = (await this.call("DELETE", `/api/v0/instances/${id}`)) as { success?: boolean; msg?: string };
      if (json && json.success === false) {
        return { destroyed: false, alreadyGone: /not found|no such/i.test(json.msg ?? "") };
      }
      return { destroyed: true, alreadyGone: false };
    } catch (err) {
      if (err instanceof VastError && err.status === 404) return { destroyed: false, alreadyGone: true };
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Remote execution + logs
  // -------------------------------------------------------------------------

  /** Vast caps a remote command at 512 characters. */
  async execute(id: number, command: string): Promise<CommandResult> {
    if (command.length > 512) {
      throw new VastError(`command is ${command.length} chars, over the 512 limit`, 400);
    }
    const json = (await this.call("PUT", `/api/v0/instances/command/${id}`, { command })) as CommandResult;
    return json;
  }

  /**
     * Returns the presigned log URL from Vast *verbatim*. Vast signs it for its
     * own object store; appending any query parameter (we used to add
     * `owner=me&apikey=`) invalidates the SigV4 signature and the fetch fails
     * with `SignatureDoesNotMatch`.
     */
    async requestLogs(
      id: number,
      opts: { tail?: number; filter?: string; daemonLogs?: boolean } = {},
    ): Promise<string> {
    const json = (await this.call("PUT", `/api/v0/instances/request_logs/${id}`, {
      tail: String(opts.tail ?? 500),
      filter: opts.filter,
        daemon_logs: opts.daemonLogs === false ? "false" : "true",
    })) as { result_url?: string };
      return json.result_url ?? "";
  }
}

/**
 * Build the tiny `onstart` bootstrap.
 *
 * It stays far under the 4048-character cap by doing exactly one thing: fetch
 * the real job script over HTTPS and run it. All secrets the script needs arrive
 * as short-lived presigned URLs or instance-scoped env, never inline here, so
 * the Vast record does not accumulate credentials.
 */
export function buildOnstart(opts: { scriptUrl: string; jobId: string; sha256?: string }): string {
  const lines = [
    "#!/bin/bash",
    "set -u",
    `JOB=${shellQuote(opts.jobId)}`,
        // Own the workdir: the bootstrap must not depend on the image having
        // pre-created it, or a plain base image dies before the fetch.
        "mkdir -p /opt/hookclip 2>/dev/null || true",
        // /var/log is root-only in most base images, so fall back to a writable path
        // instead of dying on the redirect when the image runs as non-root.
        'LOG=/var/log/hookclip-onstart.log; ( : > "$LOG" ) 2>/dev/null || LOG=/tmp/hookclip-onstart.log',
        "exec > \"$LOG\" 2>&1",
                // Without this, every diagnostic below dies in a file only SSH can read,
                // so a stalled instance looks identical to a healthy one. Push the log
                // to S3 on exit; the presigned PUT is job-scoped and expires with the job.
                "flush_bootlog() {",
                "  [ -n \"${HOOKCLIP_BOOTLOG_URL:-}\" ] || return 0",
                "  command -v curl >/dev/null 2>&1 || return 0",
                "  curl -fsS -X PUT -H 'content-type: text/plain' --max-time 20 \\",
                "    --data-binary \"@$LOG\" \"$HOOKCLIP_BOOTLOG_URL\" >/dev/null 2>&1 || true",
                "}",
                "trap flush_bootlog EXIT",
    "echo \"[bootstrap] job=$JOB at $(date -Is)\"",
        // The fetcher itself must exist before anything can be fetched. Pre-baked
        // images already ship curl; a plain base image gets it here, and wget is
        // accepted as a drop-in so the apt step can be skipped entirely.
        "if ! command -v curl >/dev/null 2>&1; then",
        "  echo '[bootstrap] curl missing, provisioning'",
        "  if [ \"$(id -u)\" = 0 ]; then SUDO=''; elif command -v sudo >/dev/null 2>&1; then SUDO='sudo'; else SUDO=''; fi",
        "  $SUDO apt-get update -qq >/dev/null 2>&1 || true",
        "  $SUDO apt-get install -y --no-install-recommends curl ca-certificates >/dev/null 2>&1 || true",
        "fi",
        "if command -v curl >/dev/null 2>&1; then",
        `  FETCH="curl -fsSL --retry 5 --retry-delay 3 --retry-connrefused -o"`,
        "elif command -v wget >/dev/null 2>&1; then",
        `  FETCH="wget -q -T 30 -t 5 -O"`,
        "else",
        "  echo '[bootstrap] no curl or wget available'; exit 1",
        "fi",
        `$FETCH /opt/hookclip/job.sh ${shellQuote(opts.scriptUrl)} || { echo "[bootstrap] fetch failed"; exit 1; }`,
    ...(opts.sha256
      ? [`echo ${shellQuote(`${opts.sha256}  /opt/hookclip/job.sh`)} | sha256sum -c - || { echo "[bootstrap] checksum mismatch"; exit 1; }`]
      : []),
    "chmod +x /opt/hookclip/job.sh",
        // `exec` would replace this shell and silently discard the EXIT trap above,
        // which is exactly how bootstrap.log went missing even on successful jobs.
        // Run it as a child so flush_bootlog still fires, then propagate its status.
        "/opt/hookclip/job.sh; rc=$?",
        'echo "[bootstrap] job.sh exited rc=$rc"',
        "exit $rc",
  ];
  return lines.join("\n");
}

/** POSIX single-quote escaping for values embedded in the bootstrap. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth, useUser } from "@clerk/nextjs";
import {
  Activity,
  AlignLeft,
  Ban,
  Blend,
  Briefcase,
  CircleAlert,
  CircleCheck,
  Contrast,
  Crop,
  Cpu,
  Droplets,
  FastForward,
  Feather,
  Film,
  Frame,
  Link2,
  LoaderCircle,
  Mic,
  Monitor,
  Palette,
  Play,
  RectangleHorizontal,
  RectangleVertical,
  Rocket,
  RotateCcw,
  Scissors,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Sun,
  Timer,
  Type,
  Upload,
  Users,
  Wind,
  Zap,
} from "lucide-react";
import { toast } from "sonner";

import { ClipsTab } from "@/components/clips/clips-tab";
import { Navbar } from "@/components/site/navbar";
import { Footer } from "@/components/site/footer";
import { FieldGroup, TextField } from "@/components/dashboard/form-fields";
import { OptionGrid, type OptionChoice } from "@/components/dashboard/option-grid";
import { SUBTITLE_STYLES, SubtitleStylePicker } from "@/components/dashboard/subtitle-styles";
import { StatTiles } from "@/components/dashboard/stat-tiles";
import { BorderBeam } from "@/components/ui/border-beam";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useJobs } from "@/hooks/use-jobs";
import { apiFetch, uploadFiles } from "@/lib/api";
import {
  buildJobBody,
  defaultForm,
  type EditorFormState,
  type UploadHandle,
} from "@/lib/steps";
import { cn } from "@/lib/utils";

type StatusState = "pending" | "ok" | "error";
type StatusLine = { text: string; state: StatusState } | null;
type Tab = "editor" | "clips";

const emptyUpload: UploadHandle = { jobId: null, sourceKey: null, srtKey: null };

/** Option values mirror lib/steps.ts TOKENS exactly — labels only may drift. */
const TRIM_PRESET_OPTIONS: OptionChoice[] = [
  { value: "none", label: "Full length", icon: Film },
  { value: "head_tail", label: "Use range", icon: Scissors },
];
const ASPECT_OPTIONS: OptionChoice[] = [
  { value: "keep", label: "Original", icon: Frame },
  { value: "9:16", label: "9:16", icon: Smartphone },
  { value: "1:1", label: "1:1", icon: Square },
  { value: "16:9", label: "16:9", icon: RectangleHorizontal },
  { value: "4:5", label: "4:5", icon: RectangleVertical },
];
const FIT_OPTIONS: OptionChoice[] = [
  { value: "pad", label: "Pad", icon: Monitor },
  { value: "crop", label: "Crop", icon: Crop },
  { value: "blur", label: "Blur", icon: Droplets },
];
const LOOK_OPTIONS: OptionChoice[] = [
  { value: "none", label: "Original", icon: Ban },
  { value: "warm", label: "Warm", icon: Sun },
  { value: "cool", label: "Cool", icon: Wind },
  { value: "mono", label: "Mono", icon: Contrast },
  { value: "vivid", label: "Vivid", icon: Palette },
  { value: "sdr", label: "HDR → SDR", icon: Blend },
];
const AUDIO_OPTIONS: OptionChoice[] = [
  { value: "none", label: "Original", icon: Ban },
  { value: "voice", label: "Boost voice", icon: Mic },
  { value: "denoise", label: "Denoise", icon: Wind },
  { value: "voice+denoise", label: "Both", icon: Activity },
];
const GRAPHICS_OPTIONS: OptionChoice[] = [
  { value: "none", label: "None", icon: Ban },
  { value: "hook", label: "Hook", icon: Zap },
  { value: "title", label: "Title", icon: Type },
  { value: "lower-third", label: "Lower third", icon: AlignLeft },
  { value: "countdown", label: "Countdown", icon: Timer },
  { value: "progress", label: "Progress bar", icon: Activity },
];
const CAPTIONS_OPTIONS: OptionChoice[] = SUBTITLE_STYLES.map((s) => ({
  value: s.id,
  label: s.label,
}));
const TRANSITION_OPTIONS: OptionChoice[] = [
  { value: "none", label: "None", icon: Ban },
  { value: "fade", label: "Fade", icon: Blend },
  { value: "fadefast", label: "Fast fade", icon: FastForward },
  { value: "fadeslow", label: "Slow fade", icon: Feather },
];
const SPEED_OPTIONS: OptionChoice[] = [
  { value: "1", label: "Normal", icon: Play },
  { value: "0.5", label: "0.5×", icon: Wind },
  { value: "0.75", label: "0.75×", icon: Wind },
  { value: "1.5", label: "1.5×", icon: FastForward },
  { value: "2", label: "2×", icon: FastForward },
];
const QUALITY_OPTIONS: OptionChoice[] = [
  { value: "18", label: "High", icon: Sparkles },
  { value: "23", label: "Balanced", icon: Activity },
  { value: "28", label: "Small", icon: Feather },
];
const DELIVER_OPTIONS: OptionChoice[] = [
  { value: "reels", label: "Reels", icon: Smartphone },
  { value: "tiktok", label: "TikTok", icon: Play },
  { value: "shorts", label: "Shorts", icon: RectangleVertical },
  { value: "youtube", label: "YouTube", icon: Monitor },
  { value: "x", label: "X", icon: Send },
  { value: "linkedin", label: "LinkedIn", icon: Briefcase },
  { value: "facebook", label: "Facebook", icon: Users },
  { value: "prores", label: "ProRes", icon: Cpu },
];
const GPU_OPTIONS: OptionChoice[] = [
  { value: "true", label: "GPU", icon: Rocket },
  { value: "false", label: "CPU", icon: Cpu },
];

function labelOf(options: OptionChoice[], value: string) {
  return options.find((o) => o.value === value)?.label ?? value;
}

export default function DashboardPage() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();

  const [form, setForm] = useState<EditorFormState>(defaultForm);
  const [busy, setBusy] = useState(false);
  const [formStatus, setFormStatus] = useState<StatusLine>(null);
  const [uploadStatus, setUploadStatus] = useState<StatusLine>(null);
  // The navbar links to /dashboard#clips, so the hash decides the first tab.
  // Read lazily (never during SSR) rather than syncing state in an effect.
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== "undefined" && window.location.hash === "#clips"
      ? "clips"
      : "editor",
  );
  const fileRef = useRef<HTMLInputElement>(null);

  // The navbar's Editor/Clips links only change the hash, so this page never
  // remounts and the lazy initial state above would stay stuck on "clips".
  useEffect(() => {
    const sync = () => setTab(window.location.hash === "#clips" ? "clips" : "editor");
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("hookclip:tab", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("hookclip:tab", sync);
    };
  }, []);

  const {
    jobs,
    error: jobsError,
    reload,
    cancel,
    remove,
  } = useJobs();
  const greeting = user?.firstName ?? user?.username ?? null;

  function selectTab(next: Tab) {
    setTab(next);
    if (next === "clips") {
      history.replaceState(null, "", "#clips");
    } else if (window.location.hash) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    window.dispatchEvent(new Event("hookclip:tab"));
  }

  if (!isLoaded) {
    return (
      <>
        <Navbar />
        <main className="mx-auto w-full max-w-7xl flex-1 space-y-4 p-4">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-64 w-full" />
        </main>
        <Footer />
      </>
    );
  }

  if (!isSignedIn) {
    return (
      <>
        <Navbar />
        <main className="flex flex-1 items-center justify-center p-6">
          <Card className="w-full max-w-md text-center">
            <CardHeader className="items-center">
              <CardTitle>Sign in to use HookClip</CardTitle>
              <CardDescription>
                A session is required so your renders stay tied to your account.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild>
                <Link href="/sign-in">Sign in</Link>
              </Button>
            </CardContent>
          </Card>
        </main>
        <Footer />
      </>
    );
  }

  function update<K extends keyof EditorFormState>(
    key: K,
    value: EditorFormState[K],
  ) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function setUploadStatusLine(msg: string, state: StatusState) {
    setUploadStatus({ text: msg, state });
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFormStatus({ text: "Queueing your render...", state: "pending" });
    try {
      let upload = emptyUpload;
      if (form.sourceKind === "upload") {
        const files = fileRef.current?.files;
        if (!files || files.length === 0)
          throw new Error("Pick a video file first.");
        upload = await uploadFiles(files, getToken, setUploadStatusLine);
      }

      const body = buildJobBody(form, upload);
      const res = await apiFetch("/api/jobs", getToken, {
        method: "POST",
        body,
      });
      const data = (await res.json()) as { job: { job_id: string } };
      const shortId = data.job.job_id.slice(0, 8);

      setFormStatus({ text: `Render ${shortId} queued.`, state: "ok" });
      toast.success(`Render ${shortId} queued`);

      setForm(defaultForm());
      setUploadStatus(null);
      if (fileRef.current) fileRef.current.value = "";
      selectTab("clips");
      await reload();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setFormStatus({ text: message, state: "error" });
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  function onReset() {
    setForm(defaultForm());
    setFormStatus(null);
    setUploadStatus(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function onCancel(id: string) {
    try {
      await cancel(id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <>
      <Navbar />
      <main className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-3 sm:p-4">
        <header className="flex flex-col gap-3 border-b border-border pb-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex min-w-0 flex-col gap-2">
            <span className="kicker">01 / Editor</span>
            <h1 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">
              Edit a video without editing.
            </h1>
            <p className="max-w-prose text-xs text-muted-foreground sm:text-sm">
              {greeting
                ? `Welcome back, ${greeting}. Pick your recipe below and hit Render.`
                : "Pick your recipe and hit Render. Finished clips land in the renders feed."}
            </p>
          </div>
          <div className="w-full max-w-md lg:w-auto">
            <StatTiles jobs={jobs} />
          </div>
        </header>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-6">
          <div
            role="tablist"
            aria-label="Dashboard view"
            className="inline-flex w-fit items-stretch rounded-sm border border-border"
          >
            {(
              [
                ["editor", "Editor"],
                ["clips", "Clips"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                id={`tab-${value}`}
                aria-selected={tab === value}
                aria-controls={`panel-${value}`}
                onClick={() => selectTab(value)}
                className={cn(
                  "h-9 px-4 font-mono text-[10px] uppercase tracking-[0.18em] transition-colors",
                  value === "clips" && "border-l border-border",
                  tab === value
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "editor" && (
            <div className="min-w-0">
              <RecipeSummary form={form} />
            </div>
          )}
        </div>

        {tab === "clips" ? (
          <section
            id="clips"
            role="tabpanel"
            aria-labelledby="tab-clips"
            className="min-h-[60vh]"
          >
            <div className="relative overflow-hidden rounded-sm border border-border bg-card">
              <div className="p-3 sm:p-4">
                <ClipsTab
                  jobs={jobs}
                  jobsError={jobsError}
                  onCancel={onCancel}
                  onReload={reload}
                  onDelete={remove}
                />
              </div>
              <BorderBeam duration={8} size={100} />
            </div>
          </section>
        ) : (
          <section
            id="panel-editor"
            role="tabpanel"
            aria-labelledby="tab-editor"
          >
            <div className="relative">
              <form onSubmit={onSubmit} className="grid gap-4">
                <div className="grid min-w-0 content-start gap-6">
                  <section aria-label="Video source">
                    <div className="relative flex flex-col gap-2.5 overflow-hidden rounded-sm border border-border bg-card p-3.5">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border pb-2.5">
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <Link2
                              className="size-4 shrink-0 stroke-[1.5] text-primary"
                              aria-hidden="true"
                            />
                            <div className="flex min-w-0 flex-col">
                              <span className="kicker">Input</span>
                              <h2 className="font-heading text-sm font-semibold tracking-tight">
                                Source
                              </h2>
                            </div>
                          </div>

                          {/* Two cards act as the source toggle; the group owns the id. */}
                          <div
                            id="source-kind"
                            role="radiogroup"
                            aria-label="Video source type"
                            data-value={form.sourceKind}
                            className="flex w-full gap-0 sm:w-auto"
                          >
                          {(
                            [
                              ["upload", "Upload", Upload],
                              ["url", "Link", Link2],
                            ] as const
                          ).map(([value, label, Icon], toggleIndex) => {
                            const selected = form.sourceKind === value;
                            return (
                              <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                tabIndex={selected ? 0 : -1}
                                onClick={() =>
                                  update(
                                    "sourceKind",
                                    value as EditorFormState["sourceKind"],
                                  )
                                }
                                className={cn(
                                  "relative flex h-9 flex-1 items-center gap-2 border border-border px-4 text-left font-mono text-[10px] uppercase tracking-[0.18em] transition-colors sm:flex-none",
                                  toggleIndex === 1 && "-ml-px",
                                  selected
                                    ? "z-10 border-primary bg-primary text-primary-foreground"
                                    : "bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
                                )}
                              >
                                <Icon
                                  className={cn(
                                    "size-3.5 shrink-0 stroke-[1.5]",
                                    selected ? "text-primary-foreground" : "text-primary",
                                  )}
                                  aria-hidden="true"
                                />
                                {label}
                                {selected && (
                                  <Badge
                                    variant="secondary"
                                    className="ml-auto h-4 gap-0.5 border-primary-foreground/30 bg-transparent px-1 text-[0.6rem] text-primary-foreground"
                                  >
                                    <CircleCheck
                                      className="size-2.5"
                                      aria-hidden="true"
                                    />
                                  </Badge>
                                )}
                              </button>
                            );
                          })}
                          </div>
                        </div>

                        {form.sourceKind === "upload" ? (
                          <div className="flex min-w-0 flex-1 flex-col gap-2">
                            <label
                              htmlFor="file-input"
                              className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
                            >
                              Video file
                            </label>
                            <input
                              id="file-input"
                              ref={fileRef}
                              type="file"
                              accept="video/*,.srt"
                              multiple
                              aria-label="Video file"
                              onChange={() => setUploadStatus(null)}
                              className="w-full cursor-pointer rounded-sm border border-dashed border-border bg-muted px-3 py-3 font-mono text-xs file:mr-3 file:cursor-pointer file:border-0 file:bg-primary file:px-3 file:py-1 file:text-[10px] file:font-medium file:uppercase file:tracking-[0.18em] file:text-primary-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
                            />
                            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                              One video file. Captions are transcribed on the GPU. Add an .srt only to override.
                            </span>
                          </div>
                        ) : (
                          <div className="flex min-w-0 flex-1 flex-col gap-2">
                            <TextField
                              id="url-input"
                              type="url"
                              label="Video link"
                              placeholder="https://..."
                              value={form.url}
                              onChange={(e) => update("url", e.target.value)}
                              hint="Any public video link; the server downloads it for you."
                            />
                            <button
                              type="button"
                              onClick={() => update("sourceKind", "upload")}
                              className="w-fit font-mono text-[10px] uppercase tracking-[0.18em] text-primary underline-offset-4 hover:underline"
                            >
                              Upload a file instead
                            </button>
                          </div>
                        )}

                        {uploadStatus && (
                          <div className="border-t border-border pt-3">
                            <StatusNote line={uploadStatus} />
                          </div>
                        )}
                      <BorderBeam duration={8} size={100} />
                    </div>
                  </section>

                  <div
                    aria-label="Editing options"
                    className="[counter-reset:step] grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
                  >
                    <FieldGroup
                      icon={SlidersHorizontal}
                      title="Details"
                      description="Trim, audio, captions and on-screen text."
                    >
                      <div className="flex flex-col gap-3">
                        <div className="flex flex-col gap-2">
                          <span className="kicker">Trim</span>
                          <div className="grid grid-cols-2 gap-2 [&>[role=radiogroup]]:col-span-2">
                            <OptionGrid
                              id="opt-trim-preset"
                              label="Length"
                              value={form.trimPreset}
                              onChange={(v) =>
                                update(
                                  "trimPreset",
                                  v as EditorFormState["trimPreset"],
                                )
                              }
                              options={TRIM_PRESET_OPTIONS}
                            />
                            <TextField
                              id="opt-trim-start"
                              type="number"
                              label="Start (seconds)"
                              min={0}
                              step={0.5}
                              aria-label="Trim start in seconds"
                              value={form.trimStart}
                              onChange={(e) =>
                                update("trimStart", Number(e.target.value))
                              }
                            />
                            <TextField
                              id="opt-trim-end"
                              type="number"
                              label="End (seconds)"
                              min={0}
                              step={0.5}
                              aria-label="Trim end in seconds"
                              value={form.trimEnd}
                              onChange={(e) =>
                                update("trimEnd", Number(e.target.value))
                              }
                            />
                          </div>
                        </div>

                        <div className="flex flex-col gap-2 border-t border-border pt-3">
                          <span className="kicker">Audio</span>
                          <OptionGrid
                            id="opt-audio"
                            label="Audio cleanup"
                            value={form.audio}
                            onChange={(v) => update("audio", v)}
                            options={AUDIO_OPTIONS}
                          />
                          <SubtitleStylePicker
                            id="opt-captions"
                            value={form.captions}
                            onChange={(v) => update("captions", v)}
                          />
                          <span className="text-xs text-muted-foreground/80">
                            Transcribed automatically on the GPU (Whisper). Upload an .srt to use your own.
                          </span>
                        </div>

                        <div className="flex flex-col gap-2 border-t border-border pt-3">
                          <span className="kicker">Graphics</span>
                          <OptionGrid
                            id="opt-graphics"
                            label="On-screen text"
                            value={form.graphics}
                            onChange={(v) => update("graphics", v)}
                            options={GRAPHICS_OPTIONS}
                          />
                          <TextField
                            id="opt-graphics-title"
                            type="text"
                            label="Title text"
                            maxLength={120}
                            placeholder="e.g. The fastest way to edit video"
                            value={form.graphicsTitle}
                            onChange={(e) =>
                              update("graphicsTitle", e.target.value)
                            }
                            hint="Required whenever an on-screen text is selected."
                          />
                        </div>
                      </div>
                    </FieldGroup>

                    <FieldGroup
                      icon={Crop}
                      title="Format"
                      description="Aspect ratio, quality and where it ships."
                    >
                      <OptionGrid
                        id="opt-aspect"
                        label="Aspect ratio"
                        value={form.aspect}
                        onChange={(v) => update("aspect", v)}
                        options={ASPECT_OPTIONS}
                      />
                      <OptionGrid
                        id="opt-fit"
                        label="Framing mode"
                        value={form.fitMode}
                        onChange={(v) => update("fitMode", v)}
                        options={FIT_OPTIONS}
                        hint="Only used when the aspect ratio changes."
                      />
                      <OptionGrid
                        id="opt-quality"
                        label="Export quality"
                        value={form.quality}
                        onChange={(v) => update("quality", v)}
                        options={QUALITY_OPTIONS}
                      />
                      <OptionGrid
                        id="opt-deliver"
                        label="Deliver to"
                        value={form.deliver}
                        onChange={(v) => update("deliver", v)}
                        options={DELIVER_OPTIONS}
                      />
                      <OptionGrid
                        id="opt-gpu"
                        label="Render on GPU"
                        value={form.gpu}
                        onChange={(v) =>
                          update("gpu", v as EditorFormState["gpu"])
                        }
                        options={GPU_OPTIONS}
                        hint="A rented GPU renders your clip much faster."
                      />
                    </FieldGroup>

                    <FieldGroup
                      icon={Palette}
                      title="Style"
                      description="Color, motion and pacing."
                    >
                      <OptionGrid
                        id="opt-look"
                        label="Color look"
                        value={form.look}
                        onChange={(v) => update("look", v)}
                        options={LOOK_OPTIONS}
                      />
                      <OptionGrid
                        id="opt-transition"
                        label="Transition"
                        value={form.transition}
                        onChange={(v) => update("transition", v)}
                        options={TRANSITION_OPTIONS}
                      />
                      <OptionGrid
                        id="opt-speed"
                        label="Playback speed"
                        value={form.speed}
                        onChange={(v) => update("speed", v)}
                        options={SPEED_OPTIONS}
                      />
                    </FieldGroup>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex gap-2">
                    <Button
                      type="submit"
                      disabled={busy}
                      className="h-12 flex-1 gap-2 rounded-sm font-mono text-xs font-semibold uppercase tracking-[0.18em]"
                      aria-label="Render my clip"
                    >
                      {busy ? (
                        <LoaderCircle
                          className="size-4 animate-spin stroke-[1.5] motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <Sparkles className="size-4 stroke-[1.5]" aria-hidden="true" />
                      )}
                      {busy ? "Rendering..." : "Render my clip"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={onReset}
                      className="h-12 gap-2 rounded-sm font-mono text-[10px] uppercase tracking-[0.18em]"
                    >
                      <RotateCcw className="size-4 stroke-[1.5]" aria-hidden="true" />
                      Reset
                    </Button>
                  </div>
                  {formStatus && <StatusNote line={formStatus} className="px-1" />}
                </div>
              </form>
            </div>
          </section>
        )}
      </main>
      <Footer />
    </>
  );
}

function RecipeSummary({ form }: { form: EditorFormState }) {
  const rows: Array<[string, string]> = [];
  rows.push(["Deliver to", labelOf(DELIVER_OPTIONS, form.deliver)]);
  rows.push(["Quality", labelOf(QUALITY_OPTIONS, form.quality)]);
  rows.push(["Renderer", form.gpu === "true" ? "GPU (fast)" : "CPU"]);
  if (form.trimPreset === "head_tail")
    rows.push(["Trim", `${form.trimStart}s → ${form.trimEnd}s`]);
  if (form.aspect !== "keep")
    rows.push([
      "Aspect",
      `${labelOf(ASPECT_OPTIONS, form.aspect)} · ${labelOf(FIT_OPTIONS, form.fitMode)}`,
    ]);
  if (form.look !== "none") rows.push(["Look", labelOf(LOOK_OPTIONS, form.look)]);
  if (form.audio !== "none")
    rows.push(["Audio", labelOf(AUDIO_OPTIONS, form.audio)]);
  if (form.graphics !== "none") {
    const title = form.graphicsTitle.trim();
    rows.push([
      "Text",
      `${labelOf(GRAPHICS_OPTIONS, form.graphics)}${title ? ` · “${title}”` : ""}`,
    ]);
  }
  if (form.captions !== "none")
    rows.push(["Captions", labelOf(CAPTIONS_OPTIONS, form.captions)]);
  if (form.transition !== "none")
    rows.push(["Transition", labelOf(TRANSITION_OPTIONS, form.transition)]);
  if (form.speed !== "1") rows.push(["Speed", `${form.speed}x`]);

  return (
    <dl
      className="flex flex-wrap items-baseline gap-x-4 gap-y-1"
      aria-label="Recipe summary"
    >
      {rows.map(([key, value]) => (
        <div key={key} className="flex items-baseline gap-1.5 text-xs">
          <dt className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            {key}
          </dt>
          <dd className="min-w-0 truncate font-mono text-[11px] text-foreground">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function StatusNote({
  line,
  className,
}: {
  line: NonNullable<StatusLine>;
  className?: string;
}) {
  const color =
    line.state === "error"
      ? "text-destructive"
      : line.state === "ok"
        ? "text-primary"
        : "text-muted-foreground";
  const Icon =
    line.state === "error"
      ? CircleAlert
      : line.state === "ok"
        ? CircleCheck
        : LoaderCircle;
  return (
    <p
      className={cn(
        "flex items-start gap-2 font-mono text-[11px] uppercase tracking-[0.14em]",
        color,
        className,
      )}
      role="status"
      aria-live="polite"
    >
      <Icon className="mt-0.5 size-4 shrink-0 stroke-[1.5]" aria-hidden="true" />
      {line.text}
    </p>
  );
}
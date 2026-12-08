"use client";

import { CircleAlert, Cpu, Download, Film, Scissors, Sparkles } from "lucide-react";
import { useRef } from "react";

import { JobCard } from "@/components/clips/job-card";
import { AnimatedBeam } from "@/components/ui/animated-beam";
import { Badge } from "@/components/ui/badge";
import { OrbitingCircles } from "@/components/ui/orbiting-circles";
import { Progress } from "@/components/ui/progress";
import { ACTIVE, statusLabel } from "@/lib/api";
import type { Job } from "@/lib/types";

export function RendersFeed({
  jobs,
  jobsError,
  onCancel,
  onReload,
  onDelete,
}: {
  jobs: Job[];
  jobsError?: string | null;
  onCancel: (id: string) => Promise<void>;
  onReload: () => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const activeCount = jobs.filter((j) => ACTIVE.has(j.status)).length;
  const doneCount = jobs.filter((j) => j.status === "succeeded").length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-col gap-1">
          <span className="kicker">Renders</span>
          <h2 className="font-heading text-xl font-semibold tracking-tight">
            My renders
          </h2>
          <p className="text-xs text-muted-foreground">
            The queue runs itself; results land here.
          </p>
        </div>
        <Badge
          variant="secondary"
          className="shrink-0 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em]"
        >
          {jobs.length === 0
            ? "Empty"
            : activeCount > 0
              ? `${activeCount} active`
              : "All done"}
        </Badge>
      </div>

      {jobs.length > 0 && (
        <div className="flex items-center gap-2">
          <Progress
            className="h-1 rounded-none"
            aria-label="Job queue progress"
            value={(doneCount / jobs.length) * 100}
          />
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
            {doneCount}/{jobs.length}
          </span>
        </div>
      )}

      {jobsError && (
        <p className="flex items-start gap-2 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {jobsError}
        </p>
      )}

      {!jobsError && jobs.length === 0 && (
        <div className="relative flex h-48 flex-col items-center justify-center gap-1 overflow-hidden rounded-sm border border-dashed border-border text-center">
          <OrbitingCircles radius={64} iconSize={22} duration={44}>
            <Film className="size-4 stroke-[1.5] text-primary" aria-hidden="true" />
          </OrbitingCircles>
          <OrbitingCircles radius={64} iconSize={22} duration={44} reverse>
            <Scissors className="size-4 stroke-[1.5] text-primary/70" aria-hidden="true" />
            <Sparkles className="size-4 stroke-[1.5] text-primary/70" aria-hidden="true" />
          </OrbitingCircles>
          <p className="relative text-sm font-medium">No renders yet</p>
          <p className="relative max-w-56 text-xs text-muted-foreground">
            Submit your first clip. It will show up here.
          </p>
        </div>
      )}

      <ul className="flex flex-col divide-y divide-border border border-border">
        {jobs.map((job) => (
          <li key={job.job_id}>
            {ACTIVE.has(job.status) && <ProcessingBeam job={job} />}
            <JobCard
              job={job}
              onCancel={onCancel}
              onReload={onReload}
              onDelete={onDelete}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProcessingBeam({ job }: { job: Job }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const gpuRef = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const total = job.progress?.step_total ?? job.step_total;
  const index = job.progress?.step_index ?? job.step_index ?? 0;
  const label = job.progress?.label ?? job.step_label ?? statusLabel(job.status);
  const caption = total
    ? `Rendering / step ${index}/${total} / ${label}`
    : statusLabel(job.status);

  const nodeClass =
    "relative z-10 flex size-9 items-center justify-center rounded-sm border border-border bg-background";

  return (
    <div className="flex flex-col gap-1 border-b border-border p-3">
      <div aria-hidden="true" ref={containerRef} className="relative h-16">
        <div className="flex h-full items-center justify-between px-2">
          <div ref={sourceRef} className={nodeClass}>
            <Film className="size-4 stroke-[1.5] text-primary" aria-hidden="true" />
          </div>
          <div ref={gpuRef} className={nodeClass}>
            <Cpu className="size-4 stroke-[1.5] text-primary" aria-hidden="true" />
          </div>
          <div ref={outputRef} className={nodeClass}>
            <Download className="size-4 stroke-[1.5] text-primary" aria-hidden="true" />
          </div>
        </div>
        <div className="absolute inset-x-8 top-1/2 hidden -translate-y-1/2 border-t border-dashed border-border motion-reduce:block" />
        <AnimatedBeam
          containerRef={containerRef}
          fromRef={sourceRef}
          toRef={gpuRef}
          curvature={0}
          duration={3}
          gradientStartColor="var(--primary)"
          gradientStopColor="var(--primary)"
          className="motion-reduce:hidden"
        />
        <AnimatedBeam
          containerRef={containerRef}
          fromRef={gpuRef}
          toRef={outputRef}
          curvature={0}
          duration={3}
          gradientStartColor="var(--primary)"
          gradientStopColor="var(--primary)"
          className="motion-reduce:hidden"
        />
      </div>
      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
        {caption}
      </p>
    </div>
  );
}
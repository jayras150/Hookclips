"use client";

import { ChevronDown, Film } from "lucide-react";
import { useState } from "react";

import { ClipCard } from "@/components/clips/clip-card";
import { RendersFeed } from "@/components/clips/renders-feed";
import { BorderBeam } from "@/components/ui/border-beam";
import { useJobs } from "@/hooks/use-jobs";
import type { Job } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * Accepts the shared job list (and job actions) as props so the dashboard
 * parent can pass the same jobs it already polls — no double polling.
 * Falls back to useJobs() so the tab still works mounted standalone.
 */
export function ClipsTab({
  jobs: jobsProp,
  jobsError,
  onCancel,
  onReload,
  onDelete,
}: {
  jobs?: Job[];
  jobsError?: string | null;
  onCancel?: (id: string) => Promise<void>;
  onReload?: () => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}) {
  const fallback = useJobs();
  const jobs = jobsProp ?? fallback.jobs;
  const clips = jobs.filter((job) => job.status === "succeeded");

  return (
    <div className="flex flex-col gap-4">
      <RendersFeed
        jobs={jobs}
        jobsError={jobsError ?? fallback.error}
        onCancel={onCancel ?? fallback.cancel}
        onReload={onReload ?? fallback.reload}
        onDelete={onDelete ?? fallback.remove}
      />

      <section className="flex flex-col gap-3">
        <h2 className="kicker">Finished clips</h2>
        {clips.length === 0 ? (
          <p className="text-xs text-muted-foreground">No finished clips yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border border border-border">
            {clips.map((job) => (
              <li key={job.job_id}>
                <ProjectCard job={job} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ProjectCard({ job }: { job: Job }) {
  const [open, setOpen] = useState(false);
  const created = new Date(job.created_at);

  return (
    <div className="relative overflow-hidden rounded-sm border border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-muted/50"
      >
        <Film className="size-4 shrink-0 stroke-[1.5] text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {job.outputs[0]?.name ?? "Render"}
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            {created.toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </p>
        </div>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 stroke-[1.5] text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="flex flex-col gap-4 border-t border-border p-3">
          {job.outputs.map((output) => (
            <ClipCard key={output.name} output={output} />
          ))}
        </div>
      )}
      <BorderBeam duration={8} size={100} />
    </div>
  );
}
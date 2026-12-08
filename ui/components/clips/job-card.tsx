"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  Download,
  LoaderCircle,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { BorderBeam } from "@/components/ui/border-beam";
import { Button } from "@/components/ui/button";
import { PanelIcon } from "@/components/ui/panel-icon";
import { Progress } from "@/components/ui/progress";
import {
  ACTIVE,
  STATUS_SUMMARY,
  downloadOutput,
  retryJob,
  shortError,
  statusLabel,
} from "@/lib/api";
import type { Job, JobOutput } from "@/lib/types";
import { cn } from "@/lib/utils";

const statusBadge: Record<
  string,
  { variant: "secondary" | "destructive"; className?: string }
> = {
  queued: { variant: "secondary" },
  provisioning: { variant: "secondary" },
  running: { variant: "secondary" },
  succeeded: { variant: "secondary" },
  failed: { variant: "destructive" },
  canceled: { variant: "destructive" },
};

export function JobCard({
  job,
  onCancel,
  onReload,
  onDelete,
}: {
  job: Job;
  onCancel: (id: string) => Promise<void>;
  /** Fired after a successful retry so the new job shows up. Optional. */
  onReload?: () => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}) {
  const { getToken } = useAuth();
  const [retrying, setRetrying] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const badge = statusBadge[job.status] ?? { variant: "secondary" as const };
  const progress = job.progress;
  const total = Number(progress?.step_total ?? job.step_total) || 0;
  const index = Number(progress?.step_index ?? job.step_index) || 0;
  const stepLabel = progress?.label ?? job.step_label ?? "";
  const isRunning = job.status === "running";
  const canRetry = job.status === "failed" || job.status === "canceled";
  const terminal =
    job.status === "succeeded" || job.status === "failed" || job.status === "canceled";

  const metaParts = [
    total > 0
      ? `${total} ${total === 1 ? "step" : "steps"}`
      : (STATUS_SUMMARY[job.status] ?? "No details yet"),
  ];
  if (isRunning && total > 0) {
    metaParts.push(`step ${index + 1}/${total}`);
    if (stepLabel) metaParts.push(stepLabel);
  }

  async function onRetry() {
    setRetrying(true);
    try {
      await retryJob(job.job_id, getToken);
      await onReload?.();
    } catch (err) {
      toast.error(shortError(err));
    } finally {
      setRetrying(false);
    }
  }

  async function onDownload(output: JobOutput) {
    setDownloading(output.name);
    try {
      await downloadOutput(output.url, output.name, getToken);
    } catch (err) {
      toast.error(shortError(err));
    } finally {
      setDownloading(null);
    }
  }

  async function onDeleteJob() {
    if (!window.confirm("Delete this render? This cannot be undone.")) return;
    setDeleting(true);
    try {
      await onDelete?.(job.job_id);
    } catch (err) {
      toast.error(shortError(err));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="relative overflow-hidden rounded-sm border border-border bg-card">
      <article className="relative p-2 sm:p-2.5">
        <PanelIcon className="pointer-events-none absolute -right-3 -bottom-3 size-14 text-foreground/5" aria-hidden="true" />

        {isRunning && (
          <span
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-0.5 bg-primary"
          />
        )}

        <div className="relative flex items-center justify-between gap-2">
          <code className="rounded-sm border border-border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-tight">
            {job.job_id.slice(0, 8)}
          </code>
          <Badge
            variant={badge.variant}
            className={cn(
              "shrink-0 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em]",
              badge.className,
            )}
          >
            {statusLabel(job.status)}
          </Badge>
        </div>

        <p className="relative mt-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
          {metaParts.join("  /  ")}
        </p>

        {isRunning &&
          (total > 0 ? (
            <Progress
              className="relative mt-1.5 h-1 rounded-none"
              aria-label="Step progress"
              value={Math.min(Math.max(((index + 1) / total) * 100, 0), 100)}
            />
          ) : (
            <div
              role="progressbar"
              aria-label="Step progress"
              aria-valuetext="Rendering in progress"
              className="relative mt-1.5 h-1 w-full animate-pulse rounded-none bg-primary/40 motion-reduce:animate-none"
            />
          ))}

        {job.error && (
          <p className="relative mt-1 text-xs text-destructive">
            {shortError(job.error)}
          </p>
        )}

        {(job.outputs?.length > 0 ||
          ACTIVE.has(job.status) ||
          canRetry ||
          terminal) && (
          <div className="relative mt-2.5 flex flex-wrap gap-1.5 border-t border-border pt-2.5">
            {job.status === "succeeded" &&
              job.outputs?.map((output) => (
                <Button
                  key={output.name}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em]"
                  onClick={() => void onDownload(output)}
                  disabled={downloading === output.name}
                >
                  {downloading === output.name ? (
                    <LoaderCircle
                      className="size-3.5 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                  ) : (
                    <Download className="size-3.5 stroke-[1.5]" aria-hidden="true" />
                  )}
                  {output.name}
                </Button>
              ))}
            {canRetry && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em]"
                onClick={() => void onRetry()}
                disabled={retrying}
              >
                {retrying ? (
                  <LoaderCircle
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <RotateCcw className="size-3.5 stroke-[1.5]" aria-hidden="true" />
                )}
                {retrying ? "Retrying..." : "Retry"}
              </Button>
            )}
            {ACTIVE.has(job.status) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground hover:text-destructive"
                onClick={() => void onCancel(job.job_id)}
              >
                <X className="size-3.5 stroke-[1.5]" aria-hidden="true" />
                Cancel
              </Button>
            )}
            {terminal && onDelete && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 rounded-sm font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground hover:text-destructive"
                disabled={deleting}
                onClick={() => void onDeleteJob()}
              >
                <Trash2 className="size-3.5 stroke-[1.5]" aria-hidden="true" />
                {deleting ? "Deleting..." : "Delete"}
              </Button>
            )}
          </div>
        )}
      </article>
      <BorderBeam duration={8} size={100} />
    </div>
  );
}
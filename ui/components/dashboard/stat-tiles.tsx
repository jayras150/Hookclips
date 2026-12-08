"use client";

import { CircleCheck, ListChecks, LoaderCircle } from "lucide-react";

import { BorderBeam } from "@/components/ui/border-beam";
import { ACTIVE } from "@/lib/api";
import type { Job } from "@/lib/types";

/** KPI strip derived from the polled job list: one bordered bar, hairline dividers. */
export function StatTiles({ jobs }: { jobs: Job[] }) {
  const active = jobs.filter((job) => ACTIVE.has(job.status)).length;
  const succeeded = jobs.filter((job) => job.status === "succeeded").length;

  const tiles = [
    {
      label: "Total renders",
      value: jobs.length,
      icon: ListChecks,
    },
    {
      label: "In progress",
      value: active,
      icon: LoaderCircle,
    },
    {
      label: "Completed",
      value: succeeded,
      icon: CircleCheck,
    },
  ];

  return (
    <dl className="relative grid grid-cols-3 divide-x divide-border overflow-hidden border border-border bg-card">
      {tiles.map(({ label, value, icon: Icon }) => (
        <div key={label} className="flex min-h-[72px] flex-col justify-between gap-1.5 p-3 sm:p-4">
          <dt className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            <Icon className="size-3.5 shrink-0 stroke-[1.5]" aria-hidden="true" />
            <span className="truncate">{label}</span>
          </dt>
          <dd className="font-mono text-2xl tabular-nums sm:text-3xl">
            {value}
          </dd>
        </div>
      ))}
      <BorderBeam duration={8} size={100} />
    </dl>
  );
}

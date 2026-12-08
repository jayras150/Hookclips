"use client";

import type { ElementType, ReactNode } from "react";

import { BorderBeam } from "@/components/ui/border-beam";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Numbered option panel in the editor grid. The grid container resets a CSS
 * `step` counter so each panel numbers itself 01, 02, ... without an extra
 * prop. Control ids live inside.
 */
export function FieldGroup({
  icon: Icon,
  title,
  description,
  className,
  children,
}: {
  icon: ElementType;
  title: string;
  description?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "relative flex h-full flex-col gap-2.5 overflow-hidden rounded-sm border border-border bg-card p-3",
        className,
      )}
    >
      <header className="flex flex-col gap-0.5 border-b border-border pb-2.5">
        <div className="flex items-baseline gap-2">
          <span
            aria-hidden="true"
            className="font-mono text-[11px] leading-none text-primary [counter-increment:step] before:content-[counter(step,decimal-leading-zero)]"
          />
          <h3 className="font-heading text-sm font-semibold tracking-tight">
            {title}
          </h3>
          <Icon
            className="ml-auto size-4 shrink-0 self-center stroke-[1.5] text-muted-foreground"
            aria-hidden="true"
          />
        </div>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </header>
      {children}
      <BorderBeam duration={8} size={100} />
    </section>
  );
}

export function TextField({
  id,
  label,
  hint,
  className,
  ...props
}: React.ComponentProps<"input"> & {
  id: string;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label
        htmlFor={id}
        className="font-mono text-[10px] font-normal uppercase tracking-[0.18em] text-muted-foreground"
      >
        {label}
      </Label>
      <Input
        id={id}
        className={cn(
          "h-8 rounded-sm border-border bg-background font-mono text-sm transition-colors hover:border-primary/50 focus-visible:border-ring",
          className,
        )}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...props}
      />
      {hint && (
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  );
}

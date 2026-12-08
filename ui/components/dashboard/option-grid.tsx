"use client";

import type { KeyboardEvent } from "react";
import { useId, useRef } from "react";
import type { LucideIcon } from "lucide-react";
import { Check } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export interface OptionChoice {
  value: string;
  label: string;
  icon?: LucideIcon;
}

/**
 * Small card grid that replaces a `<select>`. The group container owns the
 * control id and exposes the current value as `data-value`; each choice is a
 * radio button, so the form gets the same string tokens as before.
 */
export function OptionGrid({
  id,
  label,
  value,
  onChange,
  options,
  hint,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: OptionChoice[];
  hint?: string;
  className?: string;
}) {
  const labelId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const current = refs.current.indexOf(event.target as HTMLButtonElement);
    if (current === -1) return;
    const next = (current + step + options.length) % options.length;
    refs.current[next]?.focus();
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span
        id={labelId}
        className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
      >
        {label}
      </span>
      <div
        id={id}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hint ? `${id}-hint` : undefined}
        data-value={value}
        onKeyDown={onKeyDown}
        className="flex gap-1 overflow-x-auto pb-0.5 [scrollbar-width:thin]"
      >
        {options.map((option, index) => {
          const selected = option.value === value;
          const Icon = option.icon;
          return (
            <button
              key={option.value}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(option.value)}
              className={cn(
                "flex w-[4.5rem] shrink-0 flex-col justify-between gap-0.5 rounded-sm border p-1 text-left transition-colors",
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-transparent hover:bg-muted",
              )}
            >
              <span className="flex w-full items-center justify-between gap-1">
                {Icon ? (
                  <Icon
                    className={cn(
                      "size-3.5 shrink-0 stroke-[1.5]",
                      selected ? "text-primary-foreground" : "text-primary",
                    )}
                    aria-hidden="true"
                  />
                ) : (
                  <span />
                )}
                {selected && (
                  <Badge
                    variant="secondary"
                    className="h-4 gap-0.5 border-primary-foreground/30 bg-transparent px-1 text-[0.6rem] text-primary-foreground"
                  >
                    <Check className="size-2.5" aria-hidden="true" />
                  </Badge>
                )}
              </span>
              <span
                className={cn(
                  "text-xs leading-tight",
                  selected ? "font-medium" : "text-muted-foreground",
                )}
              >
                {option.label}
              </span>
            </button>
          );
        })}
      </div>
      {hint && (
        <span id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </span>
      )}
    </div>
  );
}

"use client";

import type { KeyboardEvent } from "react";
import { useId, useRef } from "react";

import { cn } from "@/lib/utils";

type Swatch = {
  bg: string;
  text: string;
  outline?: string;
  box?: boolean;
  pos: "bottom" | "top" | "center";
  karaoke?: boolean;
};

export interface SubtitleStyle {
  id: string;
  label: string;
  swatch: Swatch;
}

/** One entry per backend caption-preset token, used to render a CSS preview. */
export const SUBTITLE_STYLES: SubtitleStyle[] = [
  { id: "none", label: "None", swatch: { bg: "transparent", text: "#71717a", pos: "bottom" } },
  { id: "classic", label: "Classic", swatch: { bg: "transparent", text: "#ffffff", outline: "#000000", pos: "bottom" } },
  { id: "bold-white", label: "Bold white", swatch: { bg: "transparent", text: "#ffffff", outline: "#000000", pos: "bottom" } },
  { id: "neon-pop", label: "Neon pop", swatch: { bg: "transparent", text: "#ffffff", outline: "#ec4899", pos: "bottom" } },
  { id: "karaoke-word", label: "Karaoke word", swatch: { bg: "transparent", text: "#ffffff", outline: "#facc15", pos: "bottom", karaoke: true } },
  { id: "karaoke-sweep", label: "Karaoke sweep", swatch: { bg: "transparent", text: "#ffffff", outline: "#22d3ee", pos: "bottom", karaoke: true } },
  { id: "boxing", label: "Boxing", swatch: { bg: "transparent", text: "#ffffff", outline: "#dc2626", pos: "center" } },
  { id: "typewriter", label: "Typewriter", swatch: { bg: "transparent", text: "#d4d4d4", outline: "#171717", pos: "bottom" } },
  { id: "lowercase", label: "Lowercase", swatch: { bg: "transparent", text: "#a3a3a3", pos: "bottom" } },
  { id: "capsule", label: "Capsule", swatch: { bg: "#0f766e", text: "#ffffff", box: true, pos: "bottom" } },
  { id: "shadow-soft", label: "Soft shadow", swatch: { bg: "transparent", text: "#f5f5f5", outline: "#000000", pos: "bottom" } },
  { id: "outline-thick", label: "Thick outline", swatch: { bg: "transparent", text: "#ffffff", outline: "#111827", pos: "bottom" } },
  { id: "top-banner", label: "Top banner", swatch: { bg: "#111827", text: "#ffffff", box: true, pos: "top" } },
  { id: "cinematic", label: "Cinematic", swatch: { bg: "transparent", text: "#f5f0e6", outline: "#000000", pos: "center" } },
  { id: "retro-vhs", label: "Retro VHS", swatch: { bg: "transparent", text: "#67e8f9", outline: "#d946ef", pos: "bottom" } },
  { id: "neon-green", label: "Neon green", swatch: { bg: "transparent", text: "#39ff14", outline: "#052e16", pos: "bottom" } },
  { id: "fire", label: "Fire", swatch: { bg: "transparent", text: "#fb923c", outline: "#7c2d12", pos: "bottom" } },
  { id: "ice", label: "Ice", swatch: { bg: "transparent", text: "#7dd3fc", outline: "#0c4a6e", pos: "bottom" } },
  { id: "gold", label: "Gold", swatch: { bg: "transparent", text: "#facc15", outline: "#422006", pos: "bottom" } },
  { id: "black-box", label: "Black box", swatch: { bg: "#000000", text: "#ffffff", box: true, pos: "bottom" } },
  { id: "pop-yellow", label: "Pop yellow", swatch: { bg: "#fde047", text: "#111827", box: true, pos: "bottom" } },
  { id: "slide-up", label: "Slide up", swatch: { bg: "transparent", text: "#ffffff", outline: "#2563eb", pos: "center" } },
];

/**
 * Radio group of subtitle presets. Each choice is a mini 16:9 frame so the
 * user sees the style (color, box/outline, position, karaoke) before applying.
 */
export function SubtitleStylePicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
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
    const next = (current + step + SUBTITLE_STYLES.length) % SUBTITLE_STYLES.length;
    refs.current[next]?.focus();
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span
        id={labelId}
        className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
      >
        Captions
      </span>
      <div
        id={id}
        role="radiogroup"
        aria-labelledby={labelId}
        data-value={value}
        onKeyDown={onKeyDown}
        className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]"
      >
        {SUBTITLE_STYLES.map((style, index) => {
          const selected = style.id === value;
          const { swatch } = style;
          const align =
            swatch.pos === "top"
              ? "items-start"
              : swatch.pos === "center"
                ? "items-center"
                : "items-end";
          return (
            <button
              key={style.id}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={style.label}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(style.id)}
              className={cn(
                "flex w-14 shrink-0 flex-col gap-0.5 rounded-sm border p-0.5 text-left transition-colors",
                selected
                  ? "border-primary"
                  : "border-border hover:border-primary/50",
              )}
            >
              <div
                className={cn(
                  "flex aspect-video w-full justify-center rounded-sm bg-muted px-1.5 py-1",
                  align,
                )}
              >
                <span
                  className={cn(
                    "font-heading text-[0.55rem] leading-none",
                    swatch.box && "rounded px-1 py-0.5",
                  )}
                  style={{
                    color: swatch.text,
                    background: swatch.box ? swatch.bg : undefined,
                    textShadow: swatch.outline
                      ? `0 0 1px ${swatch.outline}, 0 1px 2px ${swatch.outline}, 0 -1px 2px ${swatch.outline}`
                      : undefined,
                  }}
                >
                  {swatch.karaoke ? (
                    <>
                      Cap
                      <span
                        className="rounded-sm px-px"
                        style={{ background: swatch.outline, color: "#000000" }}
                      >
                        tion
                      </span>
                    </>
                  ) : (
                    "Caption"
                  )}
                </span>
              </div>
              <span
                className={cn(
                  "truncate text-xs leading-tight",
                  selected ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {style.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

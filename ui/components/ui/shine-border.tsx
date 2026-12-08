"use client";

import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";

interface ShineBorderProps {
  children: ReactNode;
  className?: string;
  /** Seconds per rotation. Slow by default so it reads as ambience. */
  duration?: number;
  color?: string | string[];
  borderWidth?: number;
}

/**
 * Rotating conic-gradient border (Magic UI's ShineBorder). The visible border
 * is a single masked ring, so the contents never get covered.
 */
export function ShineBorder({
  children,
  className,
  duration = 14,
  color = ["var(--primary)", "transparent"],
  borderWidth = 1.5,
}: ShineBorderProps) {
  const id = useId().replace(/:/g, "");
  const colors = Array.isArray(color) ? color : [color];

  return (
    <div
      className={cn("relative overflow-hidden rounded-md", className)}
      style={{ padding: borderWidth }}
    >
      <style>{`
        @keyframes shine-border-${id} {
          0%   { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>
      <div
        aria-hidden="true"
        className="absolute inset-[-100%] rounded-full"
        style={{
          background: `conic-gradient(from 0deg, ${colors.join(", ")})`,
          animation: `shine-border-${id} ${duration}s linear infinite`,
        }}
      />
      <div className="relative h-full rounded-[calc(var(--radius)-1px)] bg-card">{children}</div>
    </div>
  );
}

"use client";

import { useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

interface GlareHoverProps {
  children: ReactNode;
  className?: string;
  /** Degrees of the glare band. */
  angle?: number;
  /** Peak white opacity of the band (0-1). */
  opacity?: number;
  size?: number;
}

/**
 * Diagonal glare that sweeps across its child on hover (Magic UI's GlareHover).
 * Pure CSS: a pseudo-element band is translated past the box on hover and
 * resets when the pointer leaves, so repeated hovers replay cleanly.
 */
export function GlareHover({
  children,
  className,
  angle = 30,
  opacity = 0.35,
  size = 250,
}: GlareHoverProps) {
  const ref = useRef<HTMLDivElement>(null);

  return (
    <div ref={ref} className={cn("group/glare relative overflow-hidden", className)}>
      <div className="relative z-10 h-full">{children}</div>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-20 -translate-x-full skew-x-[-12deg] transition-transform duration-700 ease-out group-hover/glare:translate-x-full"
        style={{
          background: `linear-gradient(${angle}deg, transparent 20%, color-mix(in oklab, var(--primary) ${Math.round(opacity * 100)}%, transparent) 50%, transparent 80%)`,
          width: `${size}%`,
        }}
      />
    </div>
  );
}

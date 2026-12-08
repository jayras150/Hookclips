"use client";

import { motion, useMotionTemplate, useMotionValue } from "motion/react";
import { useEffect, type MouseEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

interface MagicCardProps {
  children?: ReactNode;
  className?: string;
  /** Radius of the cursor-following highlight. */
  gradientSize?: number;
  gradientColor?: string;
  gradientFrom?: string;
  gradientTo?: string;
}

/**
 * Cursor-following glow card (Magic UI's MagicCard). The border gradient
 * starts as a flat ring and becomes a spotlight under the pointer. Motion
 * values drive CSS directly, so moving the mouse never re-renders.
 */
export function MagicCard({
  children,
  className,
  gradientSize = 220,
  gradientColor = "color-mix(in oklab, var(--primary) 22%, transparent)",
  gradientFrom = "var(--border)",
  gradientTo = "var(--border)",
}: MagicCardProps) {
  const mouseX = useMotionValue(-gradientSize);
  const mouseY = useMotionValue(-gradientSize);

  const border = useMotionTemplate`radial-gradient(${gradientSize}px circle at ${mouseX}px ${mouseY}px, ${gradientColor}, ${gradientFrom} 70%, ${gradientTo} 100%)`;

  // Park the highlight off-canvas when the pointer leaves the containing box.
  useEffect(() => {
    const reset = () => {
      mouseX.set(-gradientSize);
      mouseY.set(-gradientSize);
    };
    const onScroll = () => reset();
    window.addEventListener("blur", reset);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("blur", reset);
      window.removeEventListener("scroll", onScroll);
    };
  }, [gradientSize, mouseX, mouseY]);

  function handleMove(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    mouseX.set(event.clientX - rect.left);
    mouseY.set(event.clientY - rect.top);
  }

  return (
    <div
      className={cn("group/magic-card relative rounded-md", className)}
      onMouseMove={handleMove}
    >
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-md border border-transparent opacity-0 transition-opacity duration-300 group-hover/magic-card:opacity-100"
        style={{ background: border, WebkitMaskClip: "padding-box, border-box" }}
      />
      <div className="relative h-full rounded-md">{children}</div>
    </div>
  );
}

"use client";

import { useAuth } from "@clerk/nextjs";
import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { shortError, streamOutput } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * Same-origin video player. The source needs the Clerk bearer token, which a
 * bare `<video src>` cannot send — so we fetch the authenticated blob once and
 * hand the player an object URL, revoking it on unmount.
 */
export function ClipPlayer({
  path,
  label,
  className,
}: {
  path: string;
  label: string;
  className?: string;
}) {
  const { getToken } = useAuth();
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    streamOutput(path, getToken)
      .then((objectUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        url = objectUrl;
        setSrc(objectUrl);
      })
      .catch((err) => {
        if (!cancelled) setError(shortError(err));
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, getToken]);

  if (error) {
    return (
      <div
        className={cn(
          "flex aspect-video w-full items-center justify-center rounded-sm border border-border bg-muted font-mono text-[11px] text-muted-foreground",
          className,
        )}
      >
        {error}
      </div>
    );
  }

  if (!src) {
    return (
      <div
        className={cn(
          "flex aspect-video w-full items-center justify-center rounded-sm border border-border bg-muted",
          className,
        )}
        aria-busy="true"
      >
        <LoaderCircle
          className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none"
          aria-hidden="true"
        />
      </div>
    );
  }

  return (
    <video
      controls
      preload="metadata"
      playsInline
      src={src}
      aria-label={label}
      className={cn(
        "aspect-video w-full rounded-sm border border-border bg-black",
        className,
      )}
    />
  );
}

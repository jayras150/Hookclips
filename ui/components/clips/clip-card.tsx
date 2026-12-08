"use client";

import { useAuth } from "@clerk/nextjs";
import { Download, LoaderCircle } from "lucide-react";
import { useState } from "react";

import { ClipPlayer } from "@/components/clips/clip-player";
import { Button } from "@/components/ui/button";
import { downloadOutput, shortError } from "@/lib/api";
import type { JobOutput } from "@/lib/types";

export function ClipCard({ output }: { output: JobOutput }) {
  const { getToken } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onDownload() {
    setBusy(true);
    setError(null);
    try {
      await downloadOutput(output.url, output.name, getToken);
    } catch (err) {
      setError(shortError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <ClipPlayer path={output.url} label={output.name} />
      <div className="flex items-center justify-between gap-3 border-t border-border pt-2">
        <code className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {output.name}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void onDownload()}
          disabled={busy}
          className="gap-1.5 rounded-sm font-mono text-[10px] uppercase tracking-[0.18em]"
        >
          {busy ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="size-3.5 stroke-[1.5]" aria-hidden="true" />
          )}
          {busy ? "Downloading" : "Download"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

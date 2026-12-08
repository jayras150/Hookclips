"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";

import { ACTIVE, apiFetch } from "@/lib/api";
import type { Job } from "@/lib/types";

/**
 * Job list with the same polling contract as web/app.js: refresh every 3s
 * only while at least one job is queued/provisioning/running.
 */
export function useJobs() {
  const { getToken, isSignedIn } = useAuth();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState<string | null>(null);
  const getTokenRef = useRef(getToken);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  const reloadRef = useRef<() => Promise<void>>(async () => {});

  const reload = useCallback(async () => {
    if (!isSignedIn) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    try {
      const res = await apiFetch("/api/jobs", () => getTokenRef.current());
      const data = (await res.json()) as { jobs: Job[] };
      if (!mountedRef.current) return;
      setJobs(data.jobs);
      setError(null);
      if (data.jobs.some((job) => ACTIVE.has(job.status))) {
        timerRef.current = setTimeout(() => void reloadRef.current(), 3000);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [isSignedIn]);

  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  useEffect(() => {
    mountedRef.current = true;
    if (isSignedIn) void reload();
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [isSignedIn, reload]);

  const cancel = useCallback(
    async (id: string) => {
      await apiFetch(
        `/api/jobs/${encodeURIComponent(id)}/cancel`,
        () => getTokenRef.current(),
        { method: "POST" },
      );
      await reload();
    },
    [reload],
  );

  // Server deletes the job and its outputs.
  const remove = useCallback(
    async (id: string) => {
      await apiFetch(
        `/api/jobs/${encodeURIComponent(id)}`,
        () => getTokenRef.current(),
        { method: "DELETE" },
      );
      await reload();
    },
    [reload],
  );

  return { jobs, error, reload, cancel, remove };
}
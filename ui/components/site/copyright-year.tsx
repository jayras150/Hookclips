"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

// Next 16 refuses prerendering `new Date()` in a server component. Reading the
// clock through useSyncExternalStore renders nothing on the server and the
// current year after hydration — no effect, no hydration mismatch.
export function CopyrightYear() {
  const year = useSyncExternalStore(
    subscribe,
    () => new Date().getFullYear(),
    () => null,
  );
  return <>{year}</>;
}

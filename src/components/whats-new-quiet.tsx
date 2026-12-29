"use client";

import { useEffect, useSyncExternalStore } from "react";

let quietPages = 0;
const listeners = new Set<() => void>();

function change(by: 1 | -1) {
  quietPages += by;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function QuietWhatsNew() {
  useEffect(() => {
    change(1);
    return () => change(-1);
  }, []);
  return null;
}

export function useIsWhatsNewQuiet(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => quietPages > 0,
    () => false,
  );
}

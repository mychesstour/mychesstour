import { useState, useSyncExternalStore } from "react";

export const PROFILE_NUDGE_KEY = "mct.profileNudgeDismissed";
export const CLAIM_NUDGE_KEY = "mct.claimNudgeDismissed";

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function isDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function rememberDismissed(key: string) {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    return;
  }
}

export function useDismissed(key: string): [boolean, () => void] {
  const stored = useSyncExternalStore(
    subscribe,
    () => isDismissed(key),
    () => false,
  );
  const [justDismissed, setJustDismissed] = useState(false);

  function dismiss() {
    rememberDismissed(key);
    setJustDismissed(true);
  }

  return [stored || justDismissed, dismiss];
}

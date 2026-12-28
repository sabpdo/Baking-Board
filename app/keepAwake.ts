"use client";
/**
 * Screen Wake Lock for baking: keep the recipe on screen while cook
 * mode / a recipe is open or a timer is running, so the phone does not
 * dim or lock mid-bake. The lock is released by the browser whenever
 * the tab is hidden, so we reacquire on visibilitychange and on the
 * sentinel's own release event. Preference is per-device, default on.
 * Unsupported browsers (older iOS Safari) report supported=false and
 * the UI says so plainly instead of pretending.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const PREF_KEY = "baking-hub-keep-awake";
type WakeSentinel = {
  release: () => Promise<void>;
  addEventListener?: (type: "release", fn: () => void) => void;
};
type WakeNavigator = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeSentinel> };
};

export function wakeLockSupported(): boolean {
  return typeof navigator !== "undefined" && "wakeLock" in navigator;
}

export function useKeepAwake(active: boolean) {
  const [enabled, setEnabledState] = useState(true);
  const [held, setHeld] = useState(false);
  const sentinel = useRef<WakeSentinel | null>(null);
  const wantRef = useRef(false);

  useEffect(() => {
    try { setEnabledState(localStorage.getItem(PREF_KEY) !== "0"); } catch { /* default on */ }
  }, []);

  const setEnabled = useCallback((on: boolean) => {
    setEnabledState(on);
    try { localStorage.setItem(PREF_KEY, on ? "1" : "0"); } catch { /* noop */ }
  }, []);

  useEffect(() => {
    const want = active && enabled;
    wantRef.current = want;
    if (!want || !wakeLockSupported()) {
      sentinel.current?.release().catch(() => {});
      sentinel.current = null;
      setHeld(false);
      return;
    }
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || !wantRef.current || document.visibilityState !== "visible") return;
      if (sentinel.current) return;
      try {
        const lock = await (navigator as WakeNavigator).wakeLock!.request("screen");
        if (cancelled || !wantRef.current) { lock.release().catch(() => {}); return; }
        sentinel.current = lock;
        setHeld(true);
        lock.addEventListener?.("release", () => {
          if (sentinel.current === lock) sentinel.current = null;
          setHeld(false);
          // Browser dropped it (tab hidden, battery saver): take it back
          // when we are visible again.
          if (wantRef.current && document.visibilityState === "visible") void acquire();
        });
      } catch { setHeld(false); /* denied/low battery: recipe still works */ }
    };
    void acquire();
    const onVisible = () => { if (document.visibilityState === "visible") void acquire(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      sentinel.current?.release().catch(() => {});
      sentinel.current = null;
      setHeld(false);
    };
  }, [active, enabled]);

  return { enabled, setEnabled, held, supported: wakeLockSupported() };
}

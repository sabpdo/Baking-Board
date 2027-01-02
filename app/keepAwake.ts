"use client";
/**
 * Screen Wake Lock for baking, as ONE shared provider.
 * Recipe sheet, baking mode and the timer overlay all ask for the
 * screen to stay on. Before, each hook instance held its own
 * sentinel and its own copy of the preference, so toggling it in
 * one place left the others fighting. Now a single module-level
 * manager ref-counts every active requester, holds at most one
 * sentinel, and broadcasts one shared preference to every hook
 * instance (and across tabs, via the storage event).
 * The lock is released by the browser whenever the tab is hidden,
 * so we reacquire on visibilitychange and on the sentinel's own
 * release event. Preference is per-device, default on. Unsupported
 * browsers report supported=false and the UI says so plainly.
 */
import { createElement, useEffect, useState, type ReactNode } from "react";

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

type Listener = () => void;
const manager = {
  activeCount: 0,
  enabled: true,
  held: false,
  sentinel: null as WakeSentinel | null,
  acquiring: false,
  listeners: new Set<Listener>(),
  wired: false,
};

function emit() { for (const fn of [...manager.listeners]) fn(); }
function readPref(): boolean {
  try { return localStorage.getItem(PREF_KEY) !== "0"; } catch { return true; }
}
function wantLock(): boolean { return manager.activeCount > 0 && manager.enabled; }

async function acquire() {
  if (manager.acquiring || manager.sentinel || !wantLock()
    || !wakeLockSupported() || document.visibilityState !== "visible") return;
  manager.acquiring = true;
  try {
    const lock = await (navigator as WakeNavigator).wakeLock!.request("screen");
    if (!wantLock()) { lock.release().catch(() => {}); return; }
    manager.sentinel = lock;
    manager.held = true;
    emit();
    lock.addEventListener?.("release", () => {
      if (manager.sentinel === lock) manager.sentinel = null;
      manager.held = false;
      emit();
      if (wantLock() && document.visibilityState === "visible") void acquire();
    });
  } catch {
    manager.held = false;
    emit(); // denied/low battery: recipe still works
  } finally { manager.acquiring = false; }
}

function syncLock() {
  if (!wantLock() || !wakeLockSupported()) {
    manager.sentinel?.release().catch(() => {});
    manager.sentinel = null;
    if (manager.held) { manager.held = false; emit(); }
    return;
  }
  void acquire();
}

function wireOnce() {
  if (manager.wired || typeof window === "undefined") return;
  manager.wired = true;
  manager.enabled = readPref();
  const onVisible = () => { if (document.visibilityState === "visible") syncLock(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  window.addEventListener("storage", (e) => {
    if (e.key !== PREF_KEY) return;
    manager.enabled = e.newValue !== "0";
    emit();
    syncLock();
  });
}

export function setKeepAwakeEnabled(on: boolean) {
  wireOnce();
  manager.enabled = on;
  try { localStorage.setItem(PREF_KEY, on ? "1" : "0"); } catch { /* noop */ }
  emit();
  syncLock();
}

/** Optional provider: mounting it once (layout) wires the shared
 *  manager up front. Hooks also work without it — same singleton. */
export function KeepAwakeProvider({ children }: { children: ReactNode }) {
  useEffect(() => { wireOnce(); syncLock(); }, []);
  return createElement("span", { style: { display: "contents" } }, children);
}

export function useKeepAwake(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    wireOnce();
    const listener = () => setTick((n) => n + 1);
    manager.listeners.add(listener);
    listener();
    return () => { manager.listeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (!active) return;
    wireOnce();
    manager.activeCount += 1;
    syncLock();
    return () => {
      manager.activeCount = Math.max(0, manager.activeCount - 1);
      syncLock();
    };
  }, [active]);
  return {
    enabled: manager.enabled,
    setEnabled: setKeepAwakeEnabled,
    held: manager.held,
    supported: wakeLockSupported(),
  };
}

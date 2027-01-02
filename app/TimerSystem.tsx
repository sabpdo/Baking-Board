"use client";
/**
 * Recipe-aware timers, app-wide.
 * Tapping a duration in a step opens a draggable timer overlay preset to
 * that step. It is not a modal: no backdrop, the page stays usable, and
 * it can be moved, minimized to a pill, or closed while timers keep
 * running. Multiple timers stack in the overlay, survive navigating
 * between recipes/views, and persist (end timestamps) across refresh.
 * Alerts: chime + spoken + notification while open/background, plus
 * Web Push after fully closing (installed PWA + permission, toggled
 * in the timer footer). Screen stays awake while a timer runs.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { speakText } from "./voice";
import { useKeepAwake } from "./keepAwake";
import { cancelPush, currentPushState, disablePush, enablePush,
  schedulePush, type PushState } from "./pushClient";

export type TimerPreset = { label: string; sec: number; lowSec?: number; highSec?: number };
type BakeTimer = {
  id: string; label: string; total: number;
  endsAt: number | null; // null = paused, left holds remaining
  left: number; done: boolean;
};
type PanelState =
  | { kind: "preset"; preset: TimerPreset; nonce: number }
  | { kind: "manual"; nonce: number }
  | { kind: "timer"; id: string }
  | null;

const KEY = "baking-hub-timers-v1";
const MUTE_KEY = "baking-hub-timer-muted";
const UI_KEY = "baking-hub-timer-overlay-v1";
type OverlayUi = { x: number; y: number; minimized: boolean; open: boolean;
  w: number; h: number; expanded: boolean;
  prev?: { x: number; y: number; w: number; h: number } };
const MIN_W = 252, MIN_H = 300;
const clampSize = (w: number, h: number) => ({
  w: Math.round(Math.max(MIN_W, Math.min(w, window.innerWidth - 16))),
  h: Math.round(Math.max(MIN_H, Math.min(h, window.innerHeight - 16))),
});

const TimerCtx = createContext<{
  openTimer: (preset: TimerPreset) => void;
  openManualTimer: () => void;
  startTimer: (sec: number, label: string, opts?: { show?: boolean }) => void;
}>({ openTimer: () => {}, openManualTimer: () => {}, startTimer: () => {} });
export const useTimers = () => useContext(TimerCtx);

export function fmtClock(sec: number): string {
  sec = Math.max(0, Math.ceil(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}
function fmtPreset(sec: number): string {
  if (sec < 60) return `${sec} sec`;
  if (sec % 3600 === 0) return `${sec / 3600} hr`;
  if (sec > 3600) return `${Math.floor(sec / 3600)} hr ${Math.round((sec % 3600) / 60)} min`;
  return `${Math.round(sec / 60)} min`;
}

function chime() {
  try {
    const AC = window.AudioContext
      || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    void ctx.resume?.().catch(() => {});
    [880, 1174.66, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = "sine"; osc.frequency.value = freq;
      const t0 = ctx.currentTime + i * 0.28;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.22, t0 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + 0.6);
    });
  } catch { /* sound is a bonus; visual + spoken alerts still fire */ }
}

function notifyDone(label: string) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const title = `${label} timer done`;
    const body = "Your baking timer finished — back to the oven.";
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => reg.showNotification(title, { body, icon: "/pwa-icon/192?v=2",
          badge: "/pwa-icon/192?v=2", tag: `baking-timer-${label}` }))
        .catch(() => { try { new Notification(title, { body, icon: "/pwa-icon/192?v=2" }); } catch { /* in-page only */ } });
    } else {
      new Notification(title, { body, icon: "/pwa-icon/192?v=2" });
    }
  } catch { /* in-page timer still shows it */ }
}

const Ico = ({ d }: { d: React.ReactNode }) => (
  <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round">{d}</svg>);
const ClockIco = () => <Ico d={<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2.5h6" /></>} />;
const XIco = () => <Ico d={<path d="M6 6l12 12M18 6L6 18" />} />;
const ExpandIco = () => <Ico d={<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />} />;
const ShrinkIco = () => <Ico d={<path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />} />;
const SoundIco = ({ off }: { off: boolean }) => <Ico d={<>
  <path d="M4 9v6h4l5 4V5L8 9H4z" />
  {off ? <path d="M16 9l6 6M22 9l-6 6" /> : <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />}
</>} />;
const SunIco = ({ off }: { off: boolean }) => <Ico d={<>
  <circle cx="12" cy="12" r="4" />
  <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.5 4.5l1.5 1.5M18 18l1.5 1.5M19.5 4.5L18 6M6 18l-1.5 1.5" />
  {off && <path d="M4 4l16 16" />}
</>} />;
const BellIco = ({ off }: { off: boolean }) => <Ico d={<>
  <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15L6 16zM10 21a2 2 0 0 0 4 0" />
  {off && <path d="M4 4l16 16" />}
</>} />;

export default function TimerProvider({ children }: { children: React.ReactNode }) {
  const [timers, setTimers] = useState<BakeTimer[]>([]);
  const [panel, setPanel] = useState<PanelState>(null);
  const [ui, setUi] = useState<OverlayUi>({ x: -1, y: -1, minimized: false, open: false,
    w: 340, h: 0, expanded: false });
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const resizeRef = useRef<{ dir: string; startX: number; startY: number;
    x: number; y: number; w: number; h: number } | null>(null);
  const [muted, setMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef<Set<string>>(new Set());

  // Restore persisted timers; ones that finished while away show as done.
  useEffect(() => {
    try {
      setMuted(localStorage.getItem(MUTE_KEY) === "1");
      const savedUi = localStorage.getItem(UI_KEY);
      if (savedUi) setUi((prev) => {
        const saved = { ...prev, ...JSON.parse(savedUi) } as OverlayUi;
        const size = clampSize(saved.w || 340, saved.h || MIN_H);
        return { ...saved, w: size.w, h: saved.h ? size.h : 0,
          x: saved.x >= 0 ? Math.max(8, Math.min(saved.x, window.innerWidth - size.w - 8)) : saved.x,
          y: saved.y >= 0 ? Math.max(8, Math.min(saved.y, window.innerHeight - 64)) : saved.y };
      });
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const saved = JSON.parse(raw) as BakeTimer[];
        setTimers(saved.map((t) => t.endsAt && t.endsAt <= Date.now()
          ? { ...t, endsAt: null, left: 0, done: true } : t));
      }
    } catch { /* fresh start */ }
  }, []);
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(timers)); } catch { /* noop */ }
  }, [timers]);
  useEffect(() => {
    try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch { /* noop */ }
  }, [muted]);
  useEffect(() => {
    try { localStorage.setItem(UI_KEY, JSON.stringify(ui)); } catch { /* noop */ }
  }, [ui]);
  // Keep a restored/dragged panel inside the viewport on resize/rotate.
  useEffect(() => {
    const clamp = () => setUi((prev) => {
      const size = clampSize(prev.w || 340, prev.h || MIN_H);
      const w = size.w;
      const next = { ...prev, w, h: prev.h ? size.h : 0 };
      if (prev.x < 0 || prev.y < 0) return next;
      return { ...next,
        x: Math.max(8, Math.min(prev.x, window.innerWidth - w - 8)),
        y: Math.max(8, Math.min(prev.y, window.innerHeight - 64)) };
    });
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, []);

  const anyRunning = timers.some((t) => t.endsAt && !t.done);
  const awake = useKeepAwake(anyRunning);
  const [pushState, setPushState] = useState<PushState>("checking");
  const [pushNote, setPushNote] = useState("");
  const refreshPushState = useCallback(() => {
    currentPushState().then(setPushState).catch(() => setPushState("error"));
  }, []);
  useEffect(() => { refreshPushState(); }, [refreshPushState]);
  // Login/logout changes who owns this device's subscription:
  // re-reconcile instead of keeping the mount-time state.
  useEffect(() => {
    const onAuth = () => { setPushNote(""); refreshPushState(); };
    window.addEventListener("baking-auth-changed", onAuth);
    return () => window.removeEventListener("baking-auth-changed", onAuth);
  }, [refreshPushState]);
  /** Schedule a closed-app alert and surface any failure in the
   *  timer footer: a silently dropped schedule reads as "alert
   *  set" until the bake overruns. Null = push off, not a failure. */
  const scheduleAlert = useCallback((id: string, label: string, endsAt: number) => {
    const pending = schedulePush(id, label, endsAt);
    if (!pending) return;
    void pending.then((r) => {
      if (r.ok) { setPushNote(""); return; }
      setPushNote(r.status === 401
        ? "Log in to get closed-app timer alerts — this timer only alerts while Baking Hub is open."
        : `Closed-app alert could not be set${r.error ? `: ${r.error}` : "."} This timer still alerts while Baking Hub is open.`);
      if (r.status === 401 || r.status === 403 || r.status === 404)
        refreshPushState();
    });
  }, [refreshPushState]);
  useEffect(() => {
    if (!anyRunning && !panel) return;
    const iv = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(iv);
  }, [anyRunning, panel]);

  // Fire finish alerts exactly once per timer.
  useEffect(() => {
    for (const t of timers) {
      if (t.endsAt && !t.done && t.endsAt <= now && !fired.current.has(t.id)) {
        fired.current.add(t.id);
        if (!muted) {
          chime();
          window.setTimeout(chime, 1500);
          speakText(`${t.label} timer done!`, 1);
        }
        try { navigator.vibrate?.([220, 110, 220]); } catch { /* no haptics here */ }
        notifyDone(t.label);
        cancelPush(t.id);
        setUi((prev) => ({ ...prev, open: true, minimized: false }));
        setPanel({ kind: "timer", id: t.id });
        setTimers((ts) => ts.map((x) => x.id === t.id
          ? { ...x, endsAt: null, left: 0, done: true } : x));
      }
    }
  }, [now, timers, muted]);

  const askNotify = () => {
    try {
      if ("Notification" in window && Notification.permission === "default")
        Notification.requestPermission().catch(() => {});
    } catch { /* in-page only */ }
  };
  const startTimer = useCallback((sec: number, label: string,
    opts?: { show?: boolean }) => {
    askNotify();
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const endsAt = Date.now() + sec * 1000;
    setTimers((ts) => [...ts, { id, label, total: sec, endsAt, left: sec, done: false }]);
    scheduleAlert(id, label, endsAt);
    // Started from a step: show the minimized pill (nearest + count) so
    // several named timers stay visible without covering the step.
    if (opts?.show !== false) {
      setPanel({ kind: "timer", id });
      setUi((prev) => ({ ...prev, open: true, minimized: true }));
    }
    return id;
  }, [scheduleAlert]);
  const openTimer = useCallback((preset: TimerPreset) => {
    // A fresh nonce per tap remounts the panel, so a second preset (even
    // the same step tapped again) always replaces the shown time/label.
    setPanel({ kind: "preset", preset, nonce: Date.now() });
    setUi((prev) => ({ ...prev, open: true, minimized: false }));
  }, []);
  const openManualTimer = useCallback(() => {
    setPanel({ kind: "manual", nonce: Date.now() });
    setUi((prev) => ({ ...prev, open: true, minimized: false }));
  }, []);

  const leftOf = (t: BakeTimer) =>
    t.done ? 0 : t.endsAt ? Math.max(0, (t.endsAt - now) / 1000) : t.left;
  const patch = (id: string, fn: (t: BakeTimer) => BakeTimer) =>
    setTimers((ts) => ts.map((t) => (t.id === id ? fn(t) : t)));
  const pause = (t: BakeTimer) => { cancelPush(t.id);
    patch(t.id, (x) => ({ ...x, endsAt: null, left: leftOf(x) })); };
  const resume = (t: BakeTimer) => { askNotify(); fired.current.delete(t.id);
    const endsAt = Date.now() + t.left * 1000;
    scheduleAlert(t.id, t.label, endsAt);
    patch(t.id, (x) => ({ ...x, endsAt })); };
  const adjust = (t: BakeTimer, deltaSec: number) => {
    fired.current.delete(t.id); // adjusting a fired timer re-arms it
    const left = Math.max(5, leftOf(t) + deltaSec);
    if (t.endsAt) scheduleAlert(t.id, t.label, Date.now() + left * 1000);
    patch(t.id, (x) => ({ ...x, total: Math.max(left, x.total + deltaSec), done: false,
      endsAt: x.endsAt ? Date.now() + left * 1000 : null, left }));
  };
  const reset = (t: BakeTimer) => { fired.current.delete(t.id); cancelPush(t.id);
    patch(t.id, (x) => ({ ...x, endsAt: null, left: x.total, done: false })); };
  const remove = (id: string) => { cancelPush(id);
    setTimers((ts) => ts.filter((t) => t.id !== id));
    setPanel((m) => (m?.kind === "timer" && m.id === id ? { kind: "manual", nonce: Date.now() } : m));
  };

  const panelTimer = panel?.kind === "timer" ? timers.find((t) => t.id === panel.id) : undefined;
  const nearest = [...timers].sort((a, b) => leftOf(a) - leftOf(b))[0];
  const showOverlay = ui.open && (panel !== null || timers.length > 0);
  const clampPos = (x: number, y: number) => {
    const w = panelRef.current?.offsetWidth ?? 380;
    return {
      x: Math.max(8, Math.min(x, window.innerWidth - w - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - 64)),
    };
  };
  const onDragStart = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button,input,select,textarea,a")) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const pos = clampPos(e.clientX - dragRef.current.dx, e.clientY - dragRef.current.dy);
    setUi((prev) => ({ ...prev, ...pos }));
  };
  const onDragEnd = () => { dragRef.current = null; };
  const onResizeStart = (dir: string) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    resizeRef.current = { dir, startX: e.clientX, startY: e.clientY,
      x: rect.left, y: rect.top, w: rect.width, h: rect.height };
    setUi((prev) => ({ ...prev, x: rect.left, y: rect.top,
      w: Math.round(rect.width), h: Math.round(rect.height), expanded: false }));
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const r = resizeRef.current;
    if (!r) return;
    const dx = e.clientX - r.startX, dy = e.clientY - r.startY;
    let { x, y, w, h } = r;
    if (r.dir.includes("e")) w = r.w + dx;
    if (r.dir.includes("s")) h = r.h + dy;
    if (r.dir.includes("w")) { w = r.w - dx; }
    if (r.dir.includes("n")) { h = r.h - dy; }
    const size = clampSize(w, h);
    if (r.dir.includes("w")) x = r.x + (r.w - size.w);
    if (r.dir.includes("n")) y = r.y + (r.h - size.h);
    x = Math.max(8, Math.min(x, window.innerWidth - size.w - 8));
    y = Math.max(8, Math.min(y, window.innerHeight - 64));
    setUi((prev) => ({ ...prev, x: Math.round(x), y: Math.round(y), ...size }));
  };
  const onResizeEnd = () => { resizeRef.current = null; };
  const onMoveBy = (dx: number, dy: number) => {
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const pos = clampPos(rect.left + dx, rect.top + dy);
    setUi((prev) => ({ ...prev, ...pos }));
  };
  const onResizeBy = (dw: number, dh: number) => {
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const size = clampSize(rect.width + dw, rect.height + dh);
    setUi((prev) => ({ ...prev, ...size, expanded: false,
      x: Math.max(8, Math.min(rect.left, window.innerWidth - size.w - 8)),
      y: Math.max(8, Math.min(rect.top, window.innerHeight - 64)) }));
  };
  const onToggleExpand = () => {
    const rect = panelRef.current?.getBoundingClientRect();
    setUi((prev) => {
      if (prev.expanded && prev.prev) {
        const size = clampSize(prev.prev.w, prev.prev.h || MIN_H);
        return { ...prev, expanded: false, ...size,
          h: prev.prev.h ? size.h : 0,
          x: Math.max(8, Math.min(prev.prev.x, window.innerWidth - size.w - 8)),
          y: Math.max(8, Math.min(prev.prev.y, window.innerHeight - 64)) };
      }
      const size = clampSize(Math.min(540, window.innerWidth - 16),
        Math.min(760, window.innerHeight - 16));
      return { ...prev, expanded: true, ...size,
        prev: { x: rect?.left ?? prev.x, y: rect?.top ?? prev.y,
          w: rect?.width ?? prev.w, h: prev.h },
        x: Math.max(8, (window.innerWidth - size.w) / 2),
        y: Math.max(8, (window.innerHeight - size.h) / 2) };
    });
  };

  return (
    <TimerCtx.Provider value={{ openTimer, openManualTimer, startTimer }}>
      {children}

      {showOverlay && ui.minimized && (
        <div className="timer-overlay-pill" role="group" aria-label="Timers minimized">
          <button type="button" className="timer-pill-main"
            onClick={() => setUi((prev) => ({ ...prev, minimized: false }))}
            aria-label={nearest ? `Expand timers. ${nearest.label}, ${nearest.done ? "done" : `${fmtClock(leftOf(nearest))} left`}` : "Expand timer"}>
            <ClockIco />
            <span>{nearest ? nearest.label : "Timer"}</span>
            <b>{nearest ? (nearest.done ? "Done" : fmtClock(leftOf(nearest))) : ""}</b>
            {timers.length > 1 && <span className="timer-pill-count">{timers.length}</span>}
          </button>
          <button type="button" className="timer-pill-x" aria-label="Close timer overlay"
            onClick={() => setUi((prev) => ({ ...prev, open: false }))}><XIco /></button>
        </div>)}

      {showOverlay && !ui.minimized && panel && (
        <TimerPanel
          key={panel.kind === "timer" ? panel.id : `${panel.kind}-${panel.nonce}`}
          panel={panel} timer={panelTimer} left={panelTimer ? leftOf(panelTimer) : 0}
          muted={muted} onToggleMute={() => setMuted(!muted)}
          awake={awake} pushState={pushState} setPushState={setPushState}
          pushNote={pushNote} setPushNote={setPushNote}
          scheduleAlert={scheduleAlert}
          runningTimers={timers.filter((t) => t.endsAt && !t.done)}
          onClose={() => setUi((prev) => ({ ...prev, open: false }))}
          onMinimize={() => setUi((prev) => ({ ...prev, minimized: true }))}
          panelRef={panelRef} expanded={ui.expanded}
          style={{ width: ui.w || 340, ...(ui.h ? { height: ui.h } : {}),
            ...(ui.x >= 0 ? { left: ui.x, top: ui.y, right: "auto", bottom: "auto" } : {}) }}
          onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd}
          onResizeStart={onResizeStart} onResizeMove={onResizeMove}
          onResizeEnd={onResizeEnd} onToggleExpand={onToggleExpand}
          onMoveBy={onMoveBy} onResizeBy={onResizeBy}
          onStart={(sec, label) => { const id = startTimer(sec, label, { show: false }); setPanel({ kind: "timer", id }); }}
          onPause={pause} onResume={resume} onAdjust={adjust} onReset={reset}
          onRemove={remove}
          timers={timers}
          leftOf={leftOf}
          onOpenTimer={(id) => setPanel({ kind: "timer", id })}
          onNewTimer={() => setPanel({ kind: "manual", nonce: Date.now() })}
        />)}
    </TimerCtx.Provider>
  );
}

function TimerPanel({ panel, timer, left, muted, onToggleMute, awake, pushState, setPushState, pushNote, setPushNote, scheduleAlert, runningTimers, onClose, onMinimize, panelRef, expanded, style, onDragStart, onDragMove, onDragEnd,
  onResizeStart, onResizeMove, onResizeEnd, onToggleExpand, onMoveBy, onResizeBy, onStart,
  onPause, onResume, onAdjust, onReset, onRemove, timers, leftOf, onOpenTimer, onNewTimer }: {
  panel: NonNullable<PanelState>; timer?: BakeTimer; left: number;
  muted: boolean; onToggleMute: () => void; onClose: () => void;
  awake: ReturnType<typeof useKeepAwake>; pushState: PushState;
  setPushState: (s: PushState) => void; runningTimers: BakeTimer[];
  pushNote: string; setPushNote: (s: string) => void;
  scheduleAlert: (id: string, label: string, endsAt: number) => void;
  onMinimize: () => void; panelRef: React.RefObject<HTMLDivElement | null>;
  expanded: boolean; style?: React.CSSProperties;
  onDragStart: (e: React.PointerEvent) => void;
  onDragMove: (e: React.PointerEvent) => void;
  onDragEnd: () => void;
  onResizeStart: (dir: string) => (e: React.PointerEvent) => void;
  onResizeMove: (e: React.PointerEvent) => void;
  onResizeEnd: () => void; onToggleExpand: () => void;
  onMoveBy: (dx: number, dy: number) => void;
  onResizeBy: (dw: number, dh: number) => void;
  onStart: (sec: number, label: string) => void;
  onPause: (t: BakeTimer) => void; onResume: (t: BakeTimer) => void;
  onAdjust: (t: BakeTimer, d: number) => void; onReset: (t: BakeTimer) => void;
  onRemove: (id: string) => void;
  timers: BakeTimer[]; leftOf: (t: BakeTimer) => number;
  onOpenTimer: (id: string) => void; onNewTimer: () => void;
}) {
  const preset = panel.kind === "preset" ? panel.preset : null;
  const [sec, setSec] = useState(preset?.sec ?? 10 * 60);
  const [custom, setCustom] = useState("");
  const [label, setLabel] = useState(preset?.label ?? "Timer");
  const [confirmLong, setConfirmLong] = useState(false);
  const start = () => {
    // Over 6 hours is supported, but never by accident (a stray
    // extra zero in minutes is the usual cause).
    if (sec > 6 * 3600 && !confirmLong) { setConfirmLong(true); return; }
    onStart(sec, label.trim() || "Timer");
  };
  useEffect(() => {
    // Capture phase + stopPropagation: Escape minimizes only the timer
    // overlay, never the recipe sheet underneath it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onMinimize();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onMinimize]);

  const running = Boolean(timer?.endsAt);
  const shownSec = timer ? left : sec;
  const total = timer ? timer.total : sec;
  const frac = total > 0 ? Math.max(0, Math.min(1, shownSec / total)) : 0;
  const R = 84, C = 2 * Math.PI * R;

  return (
    <div ref={panelRef} className="timer-overlay" role="complementary"
      style={style} aria-label={timer ? `${timer.label} timer` : "Set a timer"}>
        <div className="timer-overlay-head" onPointerDown={onDragStart}
          onPointerMove={onDragMove} onPointerUp={onDragEnd} onPointerCancel={onDragEnd}
          title="Drag to move">
          <button type="button" className="timer-drag-grip"
            aria-label="Move timer panel. Drag, or use arrow keys."
            title="Drag to move, arrow keys work too"
            onPointerDown={onDragStart} onPointerMove={onDragMove}
            onPointerUp={onDragEnd} onPointerCancel={onDragEnd}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 40 : 10;
              const moves: Record<string, [number, number]> = {
                ArrowLeft: [-step, 0], ArrowRight: [step, 0],
                ArrowUp: [0, -step], ArrowDown: [0, step] };
              const m = moves[e.key];
              if (m) { e.preventDefault(); onMoveBy(m[0], m[1]); }
            }}><i /><i /><i /></button>
          <h3>{timer ? timer.label : preset ? preset.label : "Timer"}</h3>
          <button type="button" className="timer-head-btn timer-resize-btn"
            aria-label="Resize timer panel with arrow keys"
            title="Resize with arrow keys"
            onKeyDown={(e) => {
              const step = e.shiftKey ? 40 : 10;
              const sizes: Record<string, [number, number]> = {
                ArrowLeft: [-step, 0], ArrowRight: [step, 0],
                ArrowUp: [0, -step], ArrowDown: [0, step] };
              const m = sizes[e.key];
              if (m) { e.preventDefault(); onResizeBy(m[0], m[1]); }
            }}>
            <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M4 20 20 4M14 4h6v6M10 20H4v-6" /></svg>
          </button>
          <button type="button" className="timer-head-btn" aria-pressed={expanded}
            aria-label={expanded ? "Shrink timer" : "Expand timer"}
            title={expanded ? "Shrink" : "Expand"} onClick={onToggleExpand}>
            {expanded ? <ShrinkIco /> : <ExpandIco />}</button>
          <button type="button" className="timer-head-btn"
            aria-label="Minimize timer" title="Minimize" onClick={onMinimize}>–</button>
          <button type="button" className="timer-head-btn"
            aria-label="Close timer overlay" title="Close" onClick={onClose}><XIco /></button>
        </div>

        <div className="timer-ring-wrap">
          <svg className="timer-ring" viewBox="0 0 200 200" aria-hidden="true">
            <circle cx="100" cy="100" r={R} className="timer-ring-track" />
            <circle cx="100" cy="100" r={R} className="timer-ring-fill"
              strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
          </svg>
          <div className="timer-ring-center">
            <span className="timer-clock-big" role={timer?.done ? "alert" : "timer"}
              aria-label={timer?.done ? `${timer.label} timer done`
                : `${fmtClock(shownSec)} ${timer ? (running ? "left" : "paused") : "to set"}`}>
              {timer?.done ? "Done" : fmtClock(shownSec)}</span>
          </div>
        </div>

        {!timer && sec > 6 * 3600 && (
          <p className="timer-long-note" role="alert">
            That is {fmtPreset(sec)} — over 6 hours. Check the time,
            then tap Start anyway if it is right.
            <button type="button" className="text-link"
              onClick={() => { setConfirmLong(false); setSec(6 * 3600); }}>
              Use 6 hours</button>
          </p>)}
        {!timer && preset?.lowSec && preset.highSec && preset.lowSec !== preset.highSec && (
          <div className="timer-range" role="group" aria-label="Pick a time in the recipe range">
            <button type="button" className={sec === preset.lowSec ? "on" : ""}
              onClick={() => setSec(preset.lowSec!)}>{fmtPreset(preset.lowSec)}</button>
            <button type="button" className={sec === preset.sec ? "on" : ""}
              onClick={() => setSec(preset.sec)}>Midpoint</button>
            <button type="button" className={sec === preset.highSec ? "on" : ""}
              onClick={() => setSec(preset.highSec!)}>{fmtPreset(preset.highSec)}</button>
          </div>)}

        <div className="timer-controls">
          <button type="button" className="timer-adjust"
            aria-label="Subtract one minute"
            onClick={() => timer ? onAdjust(timer, -60) : setSec(Math.max(30, sec - 60))}>−1 min</button>
          {!timer ? (
            <button type="button" className="btn btn-primary timer-main-btn"
              onClick={start}>{confirmLong ? "Start anyway" : "Start"}</button>
          ) : timer.done ? (
            <button type="button" className="btn btn-primary timer-main-btn"
              onClick={() => onRemove(timer.id)}>Clear</button>
          ) : running ? (
            <button type="button" className="btn btn-primary timer-main-btn"
              onClick={() => onPause(timer)}>Pause</button>
          ) : (
            <button type="button" className="btn btn-primary timer-main-btn"
              onClick={() => onResume(timer)}>Resume</button>
          )}
          <button type="button" className="timer-adjust"
            aria-label="Add one minute"
            onClick={() => { setConfirmLong(false); if (timer) onAdjust(timer, 60); else setSec(Math.min(48 * 3600, sec + 60)); }}>+1 min</button>
        </div>

        {!timer && (
          <form className="timer-custom" onSubmit={(e) => {
            e.preventDefault();
            const mins = parseFloat(custom);
            if (mins > 0) { setConfirmLong(false);
              setSec(Math.min(48 * 3600, Math.round(mins * 60))); }
          }}>
            <input type="number" min="0.5" max="2880" step="0.5" inputMode="decimal"
              placeholder="min" value={custom}
              onChange={(e) => setCustom(e.target.value)}
              aria-label="Custom minutes" />
            <input type="text" className="timer-label-field" value={label} maxLength={48}
              onChange={(e) => setLabel(e.target.value)} aria-label="Timer name" />
            <button type="submit" className="btn">Set</button>
          </form>)}

        {timer && !timer.done && (
          <div className="timer-secondary">
            <button type="button" onClick={() => onReset(timer)}>Reset</button>
            <button type="button" onClick={() => onRemove(timer.id)}>Delete</button>
          </div>)}

        {timers.length > 0 && (
          <div className="timer-others">
            {timers.map((t) => (
              <div key={t.id} className={`timer-stack-row${timer?.id === t.id ? " on" : ""}`}>
                <button type="button" className="timer-stack-main" onClick={() => onOpenTimer(t.id)}>
                  <ClockIco /> <span>{t.label}</span> <b>{t.done ? "Done" : fmtClock(leftOf(t))}</b>
                </button>
                {!t.done && (
                  <button type="button" className="timer-stack-action"
                    aria-label={`${t.endsAt ? "Pause" : "Resume"} ${t.label}`}
                    onClick={() => t.endsAt ? onPause(t) : onResume(t)}>
                    {t.endsAt ? "Pause" : "Resume"}</button>)}
                <button type="button" className="timer-stack-action"
                  aria-label={`Clear ${t.label} timer`} onClick={() => onRemove(t.id)}>Clear</button>
              </div>))}
            <button type="button" className="timer-new-btn" onClick={onNewTimer}>+ Timer</button>
          </div>)}

        <div className="timer-foot">
          <button type="button" className={`timer-icon-btn${muted ? " off" : ""}`}
            aria-pressed={!muted} aria-label={muted ? "Sound off. Turn sound on" : "Sound on. Turn sound off"}
            title={muted ? "Sound off" : "Sound on"} onClick={onToggleMute}>
            <SoundIco off={muted} /><span>Sound</span></button>
          <button type="button" className={`timer-icon-btn${!awake.enabled ? " off" : ""}`}
            aria-pressed={awake.enabled} disabled={!awake.supported}
            aria-label={!awake.supported ? "Keep screen on unavailable"
              : awake.enabled ? "Screen stays on. Allow screen to sleep"
              : "Screen can sleep. Keep screen on"}
            title={!awake.supported ? "Keep screen on unavailable"
              : awake.enabled ? "Screen stays on" : "Keep screen on"}
            onClick={() => awake.setEnabled(!awake.enabled)}>
            <SunIco off={!awake.enabled || !awake.supported} /><span>Screen</span></button>
          {pushState !== "checking" && pushState !== "unconfigured" && (
            <button type="button" className={`timer-icon-btn${pushState !== "on" ? " off" : ""}`}
              aria-pressed={pushState === "on"}
              disabled={pushState === "unsupported" || pushState === "denied"}
              aria-label={pushState === "on" ? "Closed-app alerts on. Turn off"
                : pushState === "needs-login" ? "Log in for closed-app alerts"
                : pushState === "needs-install" ? "Install app for closed-app alerts: Share, then Add to Home Screen"
                : pushState === "denied" ? "Notifications blocked"
                : pushState === "unsupported" ? "Closed-app alerts unsupported"
                : "Turn on closed-app alerts"}
              title={pushState === "on" ? "Closed-app alerts on"
                : pushState === "needs-login" ? "Log in for closed-app alerts"
                : pushState === "needs-install" ? "Install app for closed-app alerts"
                : pushState === "denied" ? "Notifications blocked"
                : pushState === "unsupported" ? "Closed-app alerts unsupported"
                : "Closed-app alerts"}
              onClick={async () => {
                if (pushState === "on") { setPushState(await disablePush()); return; }
                if (pushState === "needs-login") {
                  setPushNote("Log in first, then turn on Alerts — closed-app alerts belong to your account.");
                  return;
                }
                const next = await enablePush();
                setPushState(next);
                if (next === "needs-login")
                  setPushNote("Log in first, then turn on Alerts — closed-app alerts belong to your account.");
                else if (next === "error")
                  setPushNote("Closed-app alerts could not be turned on. Timers still alert while Baking Hub is open.");
                if (next === "on") {
                  setPushNote("");
                  runningTimers.forEach((t) => t.endsAt && scheduleAlert(t.id, t.label, t.endsAt));
                }
              }}>
              <BellIco off={pushState !== "on"} /><span>Alerts</span></button>)}
        </div>
        {(pushNote || pushState === "needs-login") && (
          <p className="timer-push-note" role="status">
            {pushNote || "Log in to turn on closed-app alerts. Timers alert here while Baking Hub is open."}
          </p>)}
        {["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((dir) => (
          <span key={dir} className={`timer-resize timer-resize-${dir}`}
            role="separator" aria-hidden="true"
            onPointerDown={onResizeStart(dir)} onPointerMove={onResizeMove}
            onPointerUp={onResizeEnd} onPointerCancel={onResizeEnd} />))}
    </div>
  );
}

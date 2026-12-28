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
type OverlayUi = { x: number; y: number; minimized: boolean; open: boolean };

const TimerCtx = createContext<{
  openTimer: (preset: TimerPreset) => void;
  openManualTimer: () => void;
  startTimer: (sec: number, label: string) => void;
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
        .then((reg) => reg.showNotification(title, { body, icon: "/pwa-icon/192",
          badge: "/pwa-icon/192", tag: `baking-timer-${label}` }))
        .catch(() => { try { new Notification(title, { body, icon: "/pwa-icon/192" }); } catch { /* in-page only */ } });
    } else {
      new Notification(title, { body, icon: "/pwa-icon/192" });
    }
  } catch { /* in-page timer still shows it */ }
}

const Ico = ({ d }: { d: React.ReactNode }) => (
  <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round">{d}</svg>);
const ClockIco = () => <Ico d={<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2.5h6" /></>} />;
const XIco = () => <Ico d={<path d="M6 6l12 12M18 6L6 18" />} />;

export default function TimerProvider({ children }: { children: React.ReactNode }) {
  const [timers, setTimers] = useState<BakeTimer[]>([]);
  const [panel, setPanel] = useState<PanelState>(null);
  const [ui, setUi] = useState<OverlayUi>({ x: -1, y: -1, minimized: false, open: false });
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const [muted, setMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef<Set<string>>(new Set());

  // Restore persisted timers; ones that finished while away show as done.
  useEffect(() => {
    try {
      setMuted(localStorage.getItem(MUTE_KEY) === "1");
      const savedUi = localStorage.getItem(UI_KEY);
      if (savedUi) setUi((prev) => ({ ...prev, ...JSON.parse(savedUi) }));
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
      if (prev.x < 0 || prev.y < 0) return prev;
      const w = panelRef.current?.offsetWidth ?? 380;
      const h = panelRef.current?.offsetHeight ?? 120;
      return { ...prev,
        x: Math.max(8, Math.min(prev.x, window.innerWidth - w - 8)),
        y: Math.max(8, Math.min(prev.y, window.innerHeight - Math.min(h, 120) - 8)) };
    });
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, []);

  const anyRunning = timers.some((t) => t.endsAt && !t.done);
  const awake = useKeepAwake(anyRunning);
  const [pushState, setPushState] = useState<PushState>("checking");
  useEffect(() => { currentPushState().then(setPushState).catch(() => setPushState("error")); }, []);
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
  const startTimer = useCallback((sec: number, label: string) => {
    askNotify();
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const endsAt = Date.now() + sec * 1000;
    setTimers((ts) => [...ts, { id, label, total: sec, endsAt, left: sec, done: false }]);
    schedulePush(id, label, endsAt);
    return id;
  }, []);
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
  const resume = (t: BakeTimer) => { askNotify();
    const endsAt = Date.now() + t.left * 1000;
    schedulePush(t.id, t.label, endsAt);
    patch(t.id, (x) => ({ ...x, endsAt })); };
  const adjust = (t: BakeTimer, deltaSec: number) => {
    const left = Math.max(5, leftOf(t) + deltaSec);
    if (t.endsAt) schedulePush(t.id, t.label, Date.now() + left * 1000);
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

  return (
    <TimerCtx.Provider value={{ openTimer, openManualTimer, startTimer }}>
      {children}

      {showOverlay && ui.minimized && (
        <div className="timer-overlay-pill" role="group" aria-label="Timers minimized"
          style={ui.x >= 0 ? { left: ui.x, top: ui.y, right: "auto", bottom: "auto" } : undefined}>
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
          runningTimers={timers.filter((t) => t.endsAt && !t.done)}
          onClose={() => setUi((prev) => ({ ...prev, open: false }))}
          onMinimize={() => setUi((prev) => ({ ...prev, minimized: true }))}
          panelRef={panelRef}
          style={ui.x >= 0 ? { left: ui.x, top: ui.y, right: "auto", bottom: "auto" } : undefined}
          onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd}
          onStart={(sec, label) => { const id = startTimer(sec, label); setPanel({ kind: "timer", id }); }}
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

function TimerPanel({ panel, timer, left, muted, onToggleMute, awake, pushState, setPushState, runningTimers, onClose, onMinimize, panelRef, style, onDragStart, onDragMove, onDragEnd, onStart,
  onPause, onResume, onAdjust, onReset, onRemove, timers, leftOf, onOpenTimer, onNewTimer }: {
  panel: NonNullable<PanelState>; timer?: BakeTimer; left: number;
  muted: boolean; onToggleMute: () => void; onClose: () => void;
  awake: ReturnType<typeof useKeepAwake>; pushState: PushState;
  setPushState: (s: PushState) => void; runningTimers: BakeTimer[];
  onMinimize: () => void; panelRef: React.RefObject<HTMLDivElement | null>;
  style?: React.CSSProperties;
  onDragStart: (e: React.PointerEvent) => void;
  onDragMove: (e: React.PointerEvent) => void;
  onDragEnd: () => void;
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
          <span className="timer-drag-grip" aria-hidden="true"><i /><i /><i /></span>
          <h3>{timer ? timer.label : preset ? preset.label : "New timer"}</h3>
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
            <span className="timer-clock-big">{timer?.done ? "Done" : fmtClock(shownSec)}</span>
            <span className="timer-clock-sub" role={timer?.done ? "alert" : undefined}>
              {timer ? (timer.done ? "Time to check the oven"
                : running ? "Counting down" : "Paused")
                : preset?.lowSec && preset.highSec && preset.lowSec !== preset.highSec
                  ? `Recipe says ${fmtPreset(preset.lowSec)}–${fmtPreset(preset.highSec)}`
                  : "Ready when you are"}
            </span>
          </div>
        </div>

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
              onClick={() => onStart(sec, label.trim() || "Timer")}>Start timer</button>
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
            onClick={() => timer ? onAdjust(timer, 60) : setSec(Math.min(6 * 3600, sec + 60))}>+1 min</button>
        </div>

        {!timer && (
          <form className="timer-custom" onSubmit={(e) => {
            e.preventDefault();
            const mins = parseFloat(custom);
            if (mins > 0) setSec(Math.min(6 * 3600, Math.round(mins * 60)));
          }}>
            <label>Custom
              <input type="number" min="0.5" step="0.5" inputMode="decimal"
                placeholder="Minutes" value={custom}
                onChange={(e) => setCustom(e.target.value)}
                aria-label="Custom minutes" />
            </label>
            <label className="timer-label-field">Name
              <input type="text" value={label} maxLength={48}
                onChange={(e) => setLabel(e.target.value)} aria-label="Timer name" />
            </label>
            <button type="submit" className="btn">Set</button>
          </form>)}

        {timer && !timer.done && (
          <div className="timer-secondary">
            <button type="button" onClick={() => onReset(timer)}>Reset</button>
            <button type="button" onClick={() => onRemove(timer.id)}>Delete timer</button>
          </div>)}

        {timers.length > 0 && (
          <div className="timer-others">
            <p>Your timers</p>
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
            <button type="button" className="timer-new-btn" onClick={onNewTimer}>+ New timer</button>
          </div>)}

        <div className="timer-foot">
          <div className="timer-foot-btns">
            <button type="button" className="timer-mute" aria-pressed={muted}
              onClick={onToggleMute}>{muted ? "Sound off" : "Sound on"}</button>
            <button type="button" className="timer-mute" aria-pressed={awake.enabled}
              disabled={!awake.supported}
              title={awake.supported ? "Keep the screen on while baking"
                : "This browser cannot keep the screen on"}
              onClick={() => awake.setEnabled(!awake.enabled)}>
              {awake.supported
                ? awake.enabled ? (awake.held ? "Screen staying on" : "Keep screen on")
                  : "Screen can sleep"
                : "Keep screen on unavailable"}</button>
            {pushState !== "checking" && pushState !== "unconfigured" && (
              <button type="button" className="timer-mute" aria-pressed={pushState === "on"}
                disabled={pushState === "unsupported" || pushState === "denied"}
                onClick={async () => {
                  if (pushState === "on") { setPushState(await disablePush()); return; }
                  const next = await enablePush();
                  setPushState(next);
                  if (next === "on")
                    runningTimers.forEach((t) => t.endsAt && schedulePush(t.id, t.label, t.endsAt));
                }}>
                {pushState === "on" ? "Closed-app alerts on"
                  : pushState === "needs-install" ? "Install app for closed-app alerts"
                  : pushState === "denied" ? "Notifications blocked"
                  : pushState === "unsupported" ? "Closed-app alerts unsupported"
                  : "Turn on closed-app alerts"}</button>)}
          </div>
          <p>{pushState === "on"
            ? "Timer alerts arrive even after fully closing the app."
            : pushState === "needs-install"
              ? "On iPhone, closed-app alerts need Baking Hub on your home screen: Share, then Add to Home Screen, then turn them on here."
              : pushState === "denied"
                ? "Notifications are blocked for Baking Hub in your browser settings; in-page alerts still work."
                : "Alerts arrive while Baking Hub is open or in the background. Turn on closed-app alerts to get them after fully closing it."}
            {awake.supported && awake.enabled
              ? " The screen stays on while a timer runs or a recipe is open."
              : ""}</p>
        </div>
    </div>
  );
}

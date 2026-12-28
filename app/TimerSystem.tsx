"use client";
/**
 * Recipe-aware timers, app-wide.
 * Tapping a duration in a step opens the timer modal preset to that step.
 * Multiple timers run at once, live in a floating dock, survive navigating
 * between recipes/views, and persist (end timestamps) across refresh.
 * Alerts: chime + spoken + notification while the app is open or in the
 * background. After fully closing the app they cannot fire (no push yet).
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { speakText } from "./voice";

export type TimerPreset = { label: string; sec: number; lowSec?: number; highSec?: number };
type BakeTimer = {
  id: string; label: string; total: number;
  endsAt: number | null; // null = paused, left holds remaining
  left: number; done: boolean;
};
type ModalState =
  | { kind: "preset"; preset: TimerPreset }
  | { kind: "manual" }
  | { kind: "timer"; id: string }
  | null;

const KEY = "baking-hub-timers-v1";
const MUTE_KEY = "baking-hub-timer-muted";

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
  const [modal, setModal] = useState<ModalState>(null);
  const [muted, setMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const fired = useRef<Set<string>>(new Set());

  // Restore persisted timers; ones that finished while away show as done.
  useEffect(() => {
    try {
      setMuted(localStorage.getItem(MUTE_KEY) === "1");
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

  const anyRunning = timers.some((t) => t.endsAt && !t.done);
  useEffect(() => {
    if (!anyRunning && !modal) return;
    const iv = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(iv);
  }, [anyRunning, modal]);

  // Fire finish alerts exactly once per timer.
  useEffect(() => {
    for (const t of timers) {
      if (t.endsAt && !t.done && t.endsAt <= now && !fired.current.has(t.id)) {
        fired.current.add(t.id);
        if (!muted) { chime(); speakText(`${t.label} timer done!`, 1); }
        notifyDone(t.label);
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
    setTimers((ts) => [...ts, { id, label, total: sec, endsAt: Date.now() + sec * 1000, left: sec, done: false }]);
    return id;
  }, []);
  const openTimer = useCallback((preset: TimerPreset) => setModal({ kind: "preset", preset }), []);
  const openManualTimer = useCallback(() => setModal({ kind: "manual" }), []);

  const leftOf = (t: BakeTimer) =>
    t.done ? 0 : t.endsAt ? Math.max(0, (t.endsAt - now) / 1000) : t.left;
  const patch = (id: string, fn: (t: BakeTimer) => BakeTimer) =>
    setTimers((ts) => ts.map((t) => (t.id === id ? fn(t) : t)));
  const pause = (t: BakeTimer) => patch(t.id, (x) => ({ ...x, endsAt: null, left: leftOf(x) }));
  const resume = (t: BakeTimer) => { askNotify(); patch(t.id, (x) => ({ ...x, endsAt: Date.now() + x.left * 1000 })); };
  const adjust = (t: BakeTimer, deltaSec: number) => patch(t.id, (x) => {
    const left = Math.max(5, leftOf(x) + deltaSec);
    return { ...x, total: Math.max(left, x.total + deltaSec), done: false,
      endsAt: x.endsAt ? Date.now() + left * 1000 : null, left };
  });
  const reset = (t: BakeTimer) => { fired.current.delete(t.id);
    patch(t.id, (x) => ({ ...x, endsAt: null, left: x.total, done: false })); };
  const remove = (id: string) => {
    setTimers((ts) => ts.filter((t) => t.id !== id));
    setModal((m) => (m?.kind === "timer" && m.id === id ? null : m));
  };

  const modalTimer = modal?.kind === "timer" ? timers.find((t) => t.id === modal.id) : undefined;

  return (
    <TimerCtx.Provider value={{ openTimer, openManualTimer, startTimer }}>
      {children}

      {timers.length > 0 && (
        <div className="timer-dock" aria-label="Active timers">
          {timers.map((t) => (
            <span key={t.id} className={`timer-dock-item${t.done ? " done" : ""}`}>
              <button type="button" className="timer-dock-main"
                onClick={() => setModal({ kind: "timer", id: t.id })}
                aria-label={`${t.label}, ${t.done ? "done" : `${fmtClock(leftOf(t))} left`}. Open timer`}>
                <ClockIco />
                <span className="timer-dock-label">{t.label}</span>
                <b>{t.done ? "Done" : fmtClock(leftOf(t))}</b>
              </button>
              <button type="button" className="timer-dock-x" aria-label={`Clear ${t.label} timer`}
                onClick={() => remove(t.id)}><XIco /></button>
            </span>))}
          <button type="button" className="timer-dock-add" onClick={openManualTimer}
            aria-label="New timer">+ Timer</button>
        </div>)}

      {modal && (
        <TimerModal
          key={modal.kind === "timer" ? modal.id : modal.kind}
          modal={modal} timer={modalTimer} left={modalTimer ? leftOf(modalTimer) : 0}
          muted={muted} onToggleMute={() => setMuted(!muted)}
          onClose={() => setModal(null)}
          onStart={(sec, label) => { const id = startTimer(sec, label); setModal({ kind: "timer", id }); }}
          onPause={pause} onResume={resume} onAdjust={adjust} onReset={reset}
          onRemove={remove}
          others={timers.filter((t) => t.id !== modalTimer?.id)}
          leftOf={leftOf}
          onOpenOther={(id) => setModal({ kind: "timer", id })}
        />)}
    </TimerCtx.Provider>
  );
}

function TimerModal({ modal, timer, left, muted, onToggleMute, onClose, onStart,
  onPause, onResume, onAdjust, onReset, onRemove, others, leftOf, onOpenOther }: {
  modal: NonNullable<ModalState>; timer?: BakeTimer; left: number;
  muted: boolean; onToggleMute: () => void; onClose: () => void;
  onStart: (sec: number, label: string) => void;
  onPause: (t: BakeTimer) => void; onResume: (t: BakeTimer) => void;
  onAdjust: (t: BakeTimer, d: number) => void; onReset: (t: BakeTimer) => void;
  onRemove: (id: string) => void;
  others: BakeTimer[]; leftOf: (t: BakeTimer) => number;
  onOpenOther: (id: string) => void;
}) {
  const preset = modal.kind === "preset" ? modal.preset : null;
  const [sec, setSec] = useState(preset?.sec ?? 10 * 60);
  const [custom, setCustom] = useState("");
  const [label, setLabel] = useState(preset?.label ?? "Timer");
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const running = Boolean(timer?.endsAt);
  const shownSec = timer ? left : sec;
  const total = timer ? timer.total : sec;
  const frac = total > 0 ? Math.max(0, Math.min(1, shownSec / total)) : 0;
  const R = 84, C = 2 * Math.PI * R;

  return (
    <div className="timer-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="timer-modal" role="dialog" aria-modal="true"
        aria-label={timer ? `${timer.label} timer` : "Set a timer"}>
        <div className="timer-modal-head">
          <h3>{timer ? timer.label : preset ? preset.label : "New timer"}</h3>
          <button ref={closeRef} type="button" className="timer-close"
            aria-label="Close timer" onClick={onClose}><XIco /></button>
        </div>

        <div className="timer-ring-wrap">
          <svg className="timer-ring" viewBox="0 0 200 200" aria-hidden="true">
            <circle cx="100" cy="100" r={R} className="timer-ring-track" />
            <circle cx="100" cy="100" r={R} className="timer-ring-fill"
              strokeDasharray={C} strokeDashoffset={C * (1 - frac)} />
          </svg>
          <div className="timer-ring-center">
            <span className="timer-clock-big">{timer?.done ? "Done" : fmtClock(shownSec)}</span>
            <span className="timer-clock-sub">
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

        {others.length > 0 && (
          <div className="timer-others">
            <p>Also running</p>
            {others.map((t) => (
              <button key={t.id} type="button" onClick={() => onOpenOther(t.id)}>
                <ClockIco /> {t.label} <b>{t.done ? "Done" : fmtClock(leftOf(t))}</b>
              </button>))}
          </div>)}

        <div className="timer-foot">
          <button type="button" className="timer-mute" aria-pressed={muted}
            onClick={onToggleMute}>{muted ? "Sound off" : "Sound on"}</button>
          <p>Alerts arrive while Baking Hub is open or in the background,
            not after fully closing the app.</p>
        </div>
      </div>
    </div>
  );
}

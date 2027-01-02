"use client";
/**
 * Read-aloud voice: prefer natural/enhanced en-US voices over robotic
 * defaults, persist Sabrina's pick, and use OpenAI TTS via /api/tts when
 * OPENAI_API_KEY is configured server-side (falls back to browser voice).
 * Sensible defaults: rate 0.95, pitch 1.
 */
const VOICE_KEY = "bakingHubVoiceURI";
export const DEFAULT_RATE = 0.95;

const PREFERRED = [
  "samantha", "ava", "aria", "jenny", "google us english",
  "allison", "susan", "zira", "catherine", "serena", "karen", "moira",
];
const AVOID = ["fred", "albert", "zarvox", "trinoids", "whisper", "bells", "boing", "bubbles", "cellos", "deranged", "hysterical", "pipe organ", "superstar", "bad news", "good news", "junior", "ralph", "kathy", "princess", "bruce", "agnes", "vicki", "victoria"];

export function rankVoices(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const score = (v: SpeechSynthesisVoice) => {
    const name = v.name.toLowerCase();
    let s = 0;
    if (/^en[-_]us/i.test(v.lang)) s += 60;
    else if (/^en/i.test(v.lang)) s += 35;
    else s -= 80;
    const pref = PREFERRED.findIndex((p) => name.includes(p));
    if (pref >= 0) s += 70 - pref * 4;
    if (/natural|enhanced|premium|neural|online/.test(name)) s += 45;
    if (/female|woman/.test(name)) s += 8;
    if (AVOID.some((a) => name.includes(a))) s -= 90;
    if (/compact|eloquence|espeak|festival/.test(name)) s -= 50;
    if (v.default) s -= 6; // defaults are usually the robotic ones
    if (v.localService) s += 4;
    return s;
  };
  return [...voices].sort((a, b) => score(b) - score(a));
}

export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    try {
      const now = speechSynthesis.getVoices();
      if (now.length) return resolve(rankVoices(now));
      const onChange = () => {
        speechSynthesis.removeEventListener("voiceschanged", onChange);
        resolve(rankVoices(speechSynthesis.getVoices()));
      };
      speechSynthesis.addEventListener("voiceschanged", onChange);
      setTimeout(() => resolve(rankVoices(speechSynthesis.getVoices())), 1200);
    } catch { resolve([]); }
  });
}

export const savedVoiceURI = () => {
  try { return localStorage.getItem(VOICE_KEY); } catch { return null; }
};
export function saveVoiceURI(uri: string) {
  try { localStorage.setItem(VOICE_KEY, uri); } catch { /* private mode */ }
}

async function pickVoice(): Promise<SpeechSynthesisVoice | null> {
  const voices = await loadVoices();
  if (!voices.length) return null;
  const saved = savedVoiceURI();
  return voices.find((v) => v.voiceURI === saved) ?? voices[0];
}

let currentAudio: HTMLAudioElement | null = null;
let ttsAvailable: boolean | null = null; // null = untested

export function stopSpeaking() {
  try { speechSynthesis.cancel(); } catch { /* noop */ }
  if (currentAudio) { currentAudio.pause(); currentAudio = null; }
}
export function pauseSpeaking() {
  try { speechSynthesis.pause(); } catch { /* noop */ }
  currentAudio?.pause();
}
export function resumeSpeaking() {
  try { speechSynthesis.resume(); } catch { /* noop */ }
  currentAudio?.play().catch(() => {});
}

async function speakBrowser(text: string, rate: number, onEnd?: () => void) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = rate; u.pitch = 1; u.lang = "en-US";
    const voice = await pickVoice();
    if (voice) u.voice = voice;
    if (onEnd) { u.onend = onEnd; u.onerror = onEnd; }
    speechSynthesis.speak(u);
  } catch { onEnd?.(); }
}

/** Speak with OpenAI TTS when the server key exists, else ranked browser voice. */
export function speakText(text: string, rate: number = DEFAULT_RATE, onEnd?: () => void) {
  stopSpeaking();
  if (ttsAvailable === false) { void speakBrowser(text, rate, onEnd); return; }
  fetch("/api/tts", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: text.slice(0, 2000), speed: rate }),
  }).then(async (res) => {
    if (!res.ok || !res.headers.get("content-type")?.includes("audio")) {
      // 401 (paid API needs login) / 429 are temporary: fall back to
      // the browser voice now, but do not disable TTS for the session.
      if (res.status !== 401 && res.status !== 429) ttsAvailable = false;
      return speakBrowser(text, rate, onEnd);
    }
    ttsAvailable = true;
    const url = URL.createObjectURL(await res.blob());
    const audio = new Audio(url);
    currentAudio = audio;
    audio.onended = () => { URL.revokeObjectURL(url); if (currentAudio === audio) currentAudio = null; onEnd?.(); };
    audio.onerror = () => { URL.revokeObjectURL(url); void speakBrowser(text, rate, onEnd); };
    await audio.play().catch(() => speakBrowser(text, rate, onEnd));
  }).catch(() => { ttsAvailable = false; void speakBrowser(text, rate, onEnd); });
}

export function previewVoice(voice: SpeechSynthesisVoice) {
  stopSpeaking();
  try {
    const u = new SpeechSynthesisUtterance("Preheat the oven to 350 degrees. Cream the butter and sugar until fluffy.");
    u.voice = voice; u.rate = DEFAULT_RATE; u.pitch = 1; u.lang = voice.lang;
    speechSynthesis.speak(u);
  } catch { /* noop */ }
}

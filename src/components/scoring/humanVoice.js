import { supabase } from '../../lib/supabaseClient';
import { cleanTtsText } from '../../utils/humanVoices';

// Plays umpire calls with a real-sounding ElevenLabs voice (through
// /api/tts), instead of the device's built-in robot voice.
//
// - Clips are played with Web Audio. iPhones only let a page start sound
//   inside a tap, but once an AudioContext has been started by a tap it can
//   play at any time, including from the effect that runs after a point.
// - Clips are fetched ahead of time (prefetch) wherever the next call is
//   predictable, so a call plays the instant it is needed.
// - If a clip isn't ready in time, the wifi is down or the service isn't set
//   up, the caller falls back to the device voice, so a call is never lost.

// How long a call may wait for its clip before the device voice says it.
// Most calls are prefetched and play at once; this only covers a surprise.
const WAIT_MS = 2500;
const MAX_CLIPS = 300;

let ctx = null;
let current = null; // playing AudioBufferSourceNode
let playToken = 0;
const clips = new Map(); // `${voice}|${text}` -> Promise<AudioBuffer|null>
let statusPromise = null;
let authGetter = null;

function audioContext() {
  if (ctx) return ctx;
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!AC) return null;
  ctx = new AC();
  return ctx;
}

// Called inside a tap: wakes the AudioContext and plays a silent sample,
// which is what unlocks sound on iPhones for the rest of the session.
export function unlockAudio() {
  const c = audioContext();
  if (!c) return;
  if (c.state === 'suspended') c.resume().catch(() => {});
  try {
    const b = c.createBuffer(1, 1, 22050);
    const s = c.createBufferSource();
    s.buffer = b;
    s.connect(c.destination);
    s.start(0);
  } catch {
    /* ignore */
  }
}

if (typeof document !== 'undefined') {
  const onGesture = () => {
    if (!ctx || ctx.state !== 'running') unlockAudio();
  };
  for (const type of ['pointerdown', 'touchend', 'keydown']) document.addEventListener(type, onGesture, { capture: true, passive: true });
}

// The umpire phone has no account; it proves itself with its session key.
// Everyone else uses their organizer login (if any).
export function setVoiceAuth(getter) {
  authGetter = getter;
}

async function authHeader() {
  try {
    if (authGetter) {
      const v = authGetter();
      if (v) return v;
    }
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    return token ? `user:${token}` : null;
  } catch {
    return null;
  }
}

// { enabled, voices } from the server; asked once per page load.
export function humanVoiceStatus() {
  if (!statusPromise) {
    statusPromise = fetch('/api/tts?status=1', { signal: AbortSignal.timeout(6000) })
      .then((r) => (r.ok ? r.json() : { enabled: false, voices: [] }))
      .catch(() => {
        statusPromise = null; // try again later (e.g. once back online)
        return { enabled: false, voices: [] };
      });
  }
  return statusPromise;
}

async function load(voice, text) {
  const enabled = (await humanVoiceStatus()).enabled;
  if (!enabled) return null;
  const c = audioContext();
  if (!c) return null;
  const headers = {};
  const auth = await authHeader();
  if (auth) headers['x-dm-voice'] = auth;
  const res = await fetch(`/api/tts?v=${encodeURIComponent(voice)}&t=${encodeURIComponent(text)}`, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  const data = await res.arrayBuffer();
  return await new Promise((resolve) => {
    // Old Safari only has the callback form of decodeAudioData.
    const p = c.decodeAudioData(data, resolve, () => resolve(null));
    if (p && typeof p.then === 'function') p.then(resolve, () => resolve(null));
  });
}

function clip(voice, text) {
  const key = `${voice}|${text}`;
  let p = clips.get(key);
  if (p) {
    clips.delete(key); // move to the newest end
    clips.set(key, p);
    return p;
  }
  p = load(voice, text).catch(() => null);
  // A failed clip is forgotten so it can be fetched again later.
  p.then((b) => {
    if (!b && clips.get(key) === p) clips.delete(key);
  });
  clips.set(key, p);
  while (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value);
  return p;
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

// Fetches calls that are likely to be needed next, so they play instantly.
export function prefetchHuman(voice, texts) {
  if (!voice || !online()) return;
  for (const t of texts) {
    const text = cleanTtsText(t);
    if (text) clip(voice, text);
  }
}

export function stopHuman() {
  playToken += 1;
  if (current) {
    try {
      current.stop();
    } catch {
      /* already stopped */
    }
    current = null;
  }
}

// Plays `text` with the human voice. Resolves true if it played, false if the
// caller should use the device voice instead. A newer call cancels this one.
export async function playHuman(voice, text, { wait = WAIT_MS } = {}) {
  stopHuman();
  const token = playToken;
  const clean = cleanTtsText(text);
  const c = audioContext();
  if (!voice || !clean || !c || !online()) return false;
  const buffer = await Promise.race([clip(voice, clean), new Promise((r) => setTimeout(() => r(undefined), wait))]);
  if (token !== playToken) return true; // a newer call took over; stay quiet
  if (!buffer) return false;
  if (c.state === 'suspended') await c.resume().catch(() => {});
  if (c.state !== 'running' || token !== playToken) return c.state === 'running';
  const src = c.createBufferSource();
  src.buffer = buffer;
  src.connect(c.destination);
  src.onended = () => {
    if (current === src) current = null;
  };
  current = src;
  src.start(0);
  return true;
}

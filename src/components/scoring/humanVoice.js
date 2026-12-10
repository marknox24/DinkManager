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

// The free ElevenLabs plan allows only 2 requests at a time for the whole
// account, so each device asks for one clip at a time. The call needed right
// now jumps to the front of the line; prefetches wait their turn, and old
// prefetches that never started are dropped so the line stays short.
const MAX_ACTIVE = 1;
const MAX_QUEUE = 12;
const queue = []; // jobs not started yet
let active = 0;

function pump() {
  while (active < MAX_ACTIVE && queue.length) {
    const job = queue.shift();
    active += 1;
    job.run().finally(() => {
      active -= 1;
      pump();
    });
  }
}

function clip(voice, text, urgent = false) {
  const key = `${voice}|${text}`;
  const hit = clips.get(key);
  if (hit) {
    clips.delete(key); // move to the newest end
    clips.set(key, hit);
    const at = queue.indexOf(hit.job);
    if (urgent && at > 0) {
      queue.splice(at, 1);
      queue.unshift(hit.job);
    }
    return hit.promise;
  }
  let done;
  const promise = new Promise((resolve) => {
    done = resolve;
  });
  const entry = { promise, job: null };
  entry.job = {
    urgent,
    run: () => load(voice, text).catch(() => null).then(done),
    drop: () => done(null),
  };
  // A failed or dropped clip is forgotten so it can be fetched again later.
  promise.then((b) => {
    if (!b && clips.get(key) === entry) clips.delete(key);
  });
  clips.set(key, entry);
  while (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value);
  if (urgent) queue.unshift(entry.job);
  else queue.push(entry.job);
  while (queue.length > MAX_QUEUE) {
    const i = queue.findIndex((j) => !j.urgent);
    if (i === -1) break;
    queue.splice(i, 1)[0].drop();
  }
  pump();
  return promise;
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
  const buffer = await Promise.race([clip(voice, clean, true), new Promise((r) => setTimeout(() => r(undefined), wait))]);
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

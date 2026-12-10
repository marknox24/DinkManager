import { useCallback, useEffect, useRef, useState } from 'react';

// Speaks the umpire's calls out loud with the device's own voices. The sound
// goes wherever the device plays audio, so a paired Bluetooth speaker is all
// it takes for players and spectators to hear every call. A new call cuts
// off one still being spoken, so calls never fall behind.
const MUTE_KEY = 'dm:scorer-voice-off';
const VOICE_KEY = 'dm:scorer-voice';

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function readVoiceId() {
  try {
    return localStorage.getItem(VOICE_KEY) || '';
  } catch {
    return '';
  }
}

// Joke and very old robotic voices that ship with Macs and iPhones. The first
// English voice on a Mac is often "Albert", which is why calls sounded robotic.
const NOVELTY =
  /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Wobble|Fred|Good News|Jester|Junior|Organ|Superstar|Ralph|Kathy|Trinoids|Whisper|Zarvox|Grandma|Grandpa|Rocko|Eddy|Flo|Reed|Sandy|Shelley|Princess|Vicki|Victoria|Agnes|Bruce|Hysterical|Pipe Organ|Deranged)\b/i;
// Voices that sound most like a person, best first.
const PREFERRED = [
  /premium/i,
  /enhanced/i,
  /natural|neural/i,
  /^Google US English/i,
  /^Google UK English/i,
  /^(Ava|Zoe|Allison|Susan|Evan|Nathan|Tom|Joelle|Noelle|Serena|Samantha|Daniel|Karen|Moira|Tessa|Lee|Matilda|Oliver|Arthur|Martha)\b/i,
];

const rank = (v) => {
  const i = PREFERRED.findIndex((re) => re.test(v.name));
  return i === -1 ? PREFERRED.length : i;
};

// English voices worth offering, most natural first.
export function goodVoices() {
  const all = window.speechSynthesis?.getVoices?.() || [];
  return all
    .filter((v) => /^en([-_]|$)/i.test(v.lang) && !NOVELTY.test(v.name))
    .sort((a, b) => rank(a) - rank(b) || (/en[-_]US/i.test(b.lang) ? 1 : 0) - (/en[-_]US/i.test(a.lang) ? 1 : 0));
}

function pickVoice() {
  const voices = goodVoices();
  const saved = readVoiceId();
  return voices.find((v) => v.voiceURI === saved) || voices[0] || null;
}

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

export function speak(text) {
  if (!canSpeak() || !text) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const voice = pickVoice();
  if (voice) u.voice = voice;
  u.lang = voice?.lang || 'en-US';
  u.rate = 1;
  u.pitch = 1;
  u.volume = 1;
  synth.speak(u);
}

export function saveVoice(voiceURI) {
  try {
    localStorage.setItem(VOICE_KEY, voiceURI);
  } catch {
    /* ignore */
  }
}

// The list of voices loads late in some browsers; this re-renders when it does.
export function useVoices() {
  const [voices, setVoices] = useState(() => (canSpeak() ? goodVoices() : []));
  useEffect(() => {
    if (!canSpeak()) return undefined;
    const update = () => setVoices(goodVoices());
    update();
    window.speechSynthesis.addEventListener?.('voiceschanged', update);
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', update);
  }, []);
  return voices;
}

export function useAnnouncer() {
  const [muted, setMutedState] = useState(readMuted);
  const mutedRef = useRef(muted);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    // Some browsers load voices late; touching the list starts that.
    if (canSpeak()) window.speechSynthesis.getVoices();
  }, []);

  const setMuted = useCallback((next) => {
    setMutedState(next);
    try {
      localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (next && canSpeak()) window.speechSynthesis.cancel();
  }, []);

  const announce = useCallback((text) => {
    if (!mutedRef.current) speak(text);
  }, []);

  return { muted, setMuted, announce, supported: canSpeak() };
}

// For the Start tap: iPhones only allow speech that begins inside a tap, so
// the first call is spoken right there rather than from an effect.
export function announceNow(text) {
  if (!readMuted()) speak(text);
}

export { readVoiceId };

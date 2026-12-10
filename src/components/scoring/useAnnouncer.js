import { useCallback, useEffect, useRef, useState } from 'react';
import { HUMAN_PREFIX, humanIdOf, isHumanChoice } from '../../utils/humanVoices';
import { humanVoiceStatus, playHuman, prefetchHuman, stopHuman } from './humanVoice';

// Speaks the umpire's calls out loud: with a human-sounding ElevenLabs voice
// when the server has one set up and there's internet (see humanVoice.js),
// otherwise with the device's own voices. The sound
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

const hasDeviceVoice = () => typeof window !== 'undefined' && 'speechSynthesis' in window;
const hasWebAudio = () => typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
export const canSpeak = () => hasDeviceVoice() || hasWebAudio();

// Human voices the server offers (empty until /api/tts?status answers, or if
// it isn't set up). Kept here so speak() can decide without waiting.
let humanVoices = [];
let humanReady = false;
const loadHumanVoices = () =>
  humanVoiceStatus().then((s) => {
    humanVoices = s.enabled ? s.voices || [] : [];
    humanReady = true;
    return humanVoices;
  });
if (typeof window !== 'undefined') loadHumanVoices();

// The human voice to use, or null for the device voice. With nothing saved
// yet, the first human voice is the default.
export function currentHumanVoice() {
  const saved = readVoiceId();
  if (isHumanChoice(saved)) {
    const id = humanIdOf(saved);
    // Before the server has answered, trust the saved choice.
    return !humanReady || humanVoices.some((v) => v.id === id) ? id : humanVoices[0]?.id || null;
  }
  if (saved) return null; // a device voice was picked on purpose
  return humanVoices[0]?.id || null;
}

function speakDevice(text) {
  if (!hasDeviceVoice()) return;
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

let speakSeq = 0;
// opts.wait: how long to wait for a human clip (the Test button waits longer,
// since the first clip of a voice has to be made).
export function speak(text, opts) {
  if (!text) return;
  const seq = ++speakSeq;
  if (hasDeviceVoice()) window.speechSynthesis.cancel();
  const human = currentHumanVoice();
  if (!human) {
    stopHuman();
    speakDevice(text);
    return;
  }
  playHuman(human, text, opts).then((played) => {
    if (!played && seq === speakSeq) speakDevice(text);
  });
}

// Warms up calls that will probably be needed soon (no-op on device voice).
export function prefetchCalls(texts) {
  const human = currentHumanVoice();
  if (human) prefetchHuman(human, texts.filter(Boolean));
}

export function saveVoice(voiceURI) {
  try {
    localStorage.setItem(VOICE_KEY, voiceURI);
  } catch {
    /* ignore */
  }
}

// Human voices the server offers ([] when not set up); re-renders on answer.
export function useHumanVoices() {
  const [list, setList] = useState(humanVoices);
  useEffect(() => {
    let live = true;
    loadHumanVoices().then((v) => live && setList(v));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

export const humanChoice = (id) => `${HUMAN_PREFIX}${id}`;

// The list of voices loads late in some browsers; this re-renders when it does.
export function useVoices() {
  const [voices, setVoices] = useState(() => (hasDeviceVoice() ? goodVoices() : []));
  useEffect(() => {
    if (!hasDeviceVoice()) return undefined;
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
    if (hasDeviceVoice()) window.speechSynthesis.getVoices();
  }, []);

  const setMuted = useCallback((next) => {
    setMutedState(next);
    try {
      localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (next) {
      speakSeq += 1;
      stopHuman();
      if (hasDeviceVoice()) window.speechSynthesis.cancel();
    }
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

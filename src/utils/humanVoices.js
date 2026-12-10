// Human-sounding umpire voices from ElevenLabs, shared by the phone/scorer
// (the voice picker) and /api/tts (which only speaks with these). Extra
// voices can be added without a code change through the
// ELEVENLABS_EXTRA_VOICES setting ("id:Name,id:Name").

// ElevenLabs' own built-in voices: the only ones a free account may use from
// an app (shared library voices, like the Filipino ones, need a paid plan;
// add them with ELEVENLABS_EXTRA_VOICES after upgrading).
export const HUMAN_VOICES = [
  { id: 'nPczCjzI2devNBz1zQrb', name: 'Brian', gender: 'Man', note: 'deep, American' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', gender: 'Woman', note: 'confident, American' },
  { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', gender: 'Man', note: 'warm, British' },
  { id: 'cgSgspJ2msm6clMCkdW9', name: 'Jessica', gender: 'Woman', note: 'bright, American' },
  { id: 'CwhRBWXzGAHq8TQ4Fs17', name: 'Roger', gender: 'Man', note: 'relaxed, American' },
  { id: 'FGY2WhTYpPnrIDTdsKH5', name: 'Laura', gender: 'Woman', note: 'upbeat, American' },
];

const VOICE_ID_RE = /^[A-Za-z0-9]{10,40}$/;

// "id:Name,id:Name" -> [{ id, name, gender, note }]
export function parseExtraVoices(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((part) => {
      const [id, ...rest] = part.trim().split(':');
      const name = rest.join(':').trim();
      return VOICE_ID_RE.test(id || '') ? { id, name: name || id, gender: '', note: 'added' } : null;
    })
    .filter(Boolean);
}

export function allHumanVoices(extraRaw) {
  const extra = parseExtraVoices(extraRaw).filter((v) => !HUMAN_VOICES.some((h) => h.id === v.id));
  return [...HUMAN_VOICES, ...extra];
}

// What may be sent to the voice service: one short umpire call. Letters in
// any language (player names like "Nuñez"), digits and light punctuation.
export const MAX_TTS_CHARS = 140;
const TTS_TEXT_RE = /^[\p{L}\p{M}0-9 ,.'!?-]+$/u;

export function cleanTtsText(text) {
  const t = String(text || '').replace(/\s*&\s*/g, ' and ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > MAX_TTS_CHARS || !TTS_TEXT_RE.test(t)) return null;
  return t;
}

// Saved voice choice: "el:<id>" is an ElevenLabs voice, anything else is a
// device voice's voiceURI.
export const HUMAN_PREFIX = 'el:';
export const isHumanChoice = (saved) => typeof saved === 'string' && saved.startsWith(HUMAN_PREFIX);
export const humanIdOf = (saved) => (isHumanChoice(saved) ? saved.slice(HUMAN_PREFIX.length) : null);

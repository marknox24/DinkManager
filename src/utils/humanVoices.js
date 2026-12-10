// Human-sounding umpire voices from ElevenLabs, shared by the phone/scorer
// (the voice picker) and /api/tts (which only speaks with these). Each one
// has to be added to the ElevenLabs account under "My Voices" before the API
// can use it. Extra voices can be added without a code change through the
// ELEVENLABS_EXTRA_VOICES setting ("id:Name,id:Name").

// Free-plan voices only (premium library voices need a paid ElevenLabs plan).
export const HUMAN_VOICES = [
  { id: '24JGmqE2AvYy6abpAy3g', name: 'Lloyd', gender: 'Man', note: 'sports announcer' },
  { id: 'XeomjLZoU5rr4yNIg16w', name: 'Maia', gender: 'Woman', note: 'Filipino' },
  { id: 'vy5FHcwTzRxpcxreOntL', name: 'Manny', gender: 'Man', note: 'Filipino' },
  { id: 'u0P5zPuh3SvxTi9vSTCn', name: 'Zia', gender: 'Woman', note: 'Filipino' },
  { id: '4RLeKvASM0Zt73Htf5GF', name: 'Maria', gender: 'Woman', note: 'Filipino' },
  { id: '6LXO12QQcaZd6xGp9UIZ', name: 'Cielle', gender: 'Woman', note: 'Filipino' },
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
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > MAX_TTS_CHARS || !TTS_TEXT_RE.test(t)) return null;
  return t;
}

// Saved voice choice: "el:<id>" is an ElevenLabs voice, anything else is a
// device voice's voiceURI.
export const HUMAN_PREFIX = 'el:';
export const isHumanChoice = (saved) => typeof saved === 'string' && saved.startsWith(HUMAN_PREFIX);
export const humanIdOf = (saved) => (isHumanChoice(saved) ? saved.slice(HUMAN_PREFIX.length) : null);

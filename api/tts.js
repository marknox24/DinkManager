// Speaks one umpire call ("Four, two, one. Serve.") with a human-sounding
// ElevenLabs voice and returns it as an MP3.
//
// GET /api/tts?v=<voiceId>&t=<text>   -> audio/mpeg
// GET /api/tts?status=1               -> { enabled, voices }
//
// Cost and speed: the answer for a given voice + text never changes, so the
// CDN keeps it for a year. Umpire calls repeat constantly ("Side out.",
// "Zero, zero, two. Serve."), so after the first few matches almost every
// call is served from the CDN and never reaches ElevenLabs or this function.
//
// Only a signed-in organizer or a signed-in umpire phone can make a NEW clip
// (header x-dm-voice: "user:<jwt>" or "umpire:<session>"); anyone can get a
// clip that is already cached. This keeps strangers from spending the
// account's credits. Needs ELEVENLABS_API_KEY; optional ELEVENLABS_MODEL and
// ELEVENLABS_EXTRA_VOICES.
import { allHumanVoices, cleanTtsText } from '../src/utils/humanVoices.js';
import { sendError } from './_cache.js';

const DEFAULT_MODEL = 'eleven_multilingual_v2';

function config() {
  // Trimmed: a key pasted into Vercel often carries a stray space or newline.
  const key = (process.env.ELEVENLABS_API_KEY || '').trim();
  if (!key) return null;
  return {
    key,
    model: process.env.ELEVENLABS_MODEL || DEFAULT_MODEL,
    base: process.env.ELEVENLABS_API_URL || 'https://api.elevenlabs.io',
    voices: allHumanVoices(process.env.ELEVENLABS_EXTRA_VOICES),
    supabaseUrl: process.env.VITE_SUPABASE_URL,
    anon: process.env.VITE_SUPABASE_ANON_KEY,
  };
}

async function isAllowed(cfg, header) {
  const m = /^(user|umpire):(\S{10,4096})$/.exec(header || '');
  if (!m || !cfg.supabaseUrl || !cfg.anon) return false;
  try {
    if (m[1] === 'user') {
      const res = await fetch(`${cfg.supabaseUrl}/auth/v1/user`, {
        headers: { apikey: cfg.anon, Authorization: `Bearer ${m[2]}` },
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    }
    const res = await fetch(`${cfg.supabaseUrl}/rest/v1/rpc/umpire_current_match`, {
      method: 'POST',
      headers: { apikey: cfg.anon, Authorization: `Bearer ${cfg.anon}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_session: m[2] }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return body?.error !== 'signed_out';
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return sendError(res, 405, 'GET only');
  const cfg = config();
  const q = req.query || {};

  if (q.status) {
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
    res.status(200).json({ enabled: !!cfg, voices: cfg ? cfg.voices : [] });
    return;
  }

  if (!cfg) return sendError(res, 503, 'human voices are not set up');
  const voice = cfg.voices.find((v) => v.id === q.v);
  if (!voice) return sendError(res, 400, 'unknown voice');
  const text = cleanTtsText(q.t);
  if (!text) return sendError(res, 400, 'text not allowed');
  if (!(await isAllowed(cfg, req.headers['x-dm-voice']))) return sendError(res, 401, 'sign in first');

  // The free plan allows 2 requests at a time for the whole account, so with
  // several umpire phones a request can be told "busy" (429); waiting a
  // moment and asking again almost always works.
  let upstream;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      upstream = await fetch(`${cfg.base}/v1/text-to-speech/${voice.id}?output_format=mp3_44100_64`, {
        method: 'POST',
        headers: { 'xi-api-key': cfg.key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({
          text,
          model_id: cfg.model,
          // A little less "stable" than the default gives a livelier, more
          // human read; speaker boost keeps it clear through a cheap speaker.
          voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true, speed: 1.05 },
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      return sendError(res, 504, 'voice service did not answer');
    }
    if (upstream.status !== 429 || attempt === 4) break;
    await upstream.arrayBuffer().catch(() => null);
    await new Promise((r) => setTimeout(r, 300 * (attempt + 1) + Math.random() * 300));
  }
  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    console.error('tts upstream', upstream.status, detail.slice(0, 300));
    return sendError(res, 502, `voice service error ${upstream.status}`);
  }
  const audio = Buffer.from(await upstream.arrayBuffer());
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Content-Length', String(audio.length));
  res.setHeader('Cache-Control', 'public, max-age=604800, s-maxage=31536000, immutable');
  res.status(200).send(audio);
}

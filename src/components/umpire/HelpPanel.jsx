import { useState } from 'react';
import { CheckCircle2, CloudOff, HeartPulse, LifeBuoy, Loader2, Play, X } from 'lucide-react';
import { ASSIST_TOPICS, MEDICAL_MINUTES, formatClock, medicalLeft, topicLabel } from '../../utils/umpirePhone';
import { useNow } from '../../hooks/useNow';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// `help` (useHelpQueue) sends calls, or keeps them on the phone with no
// signal; a kept one is `queued` until it gets through.

function statusLine(req) {
  if (req.queued) return 'No signal — it sends by itself when it’s back. Raise your hand for the head umpire.';
  if (req.resolved_at) return req.resolved_by === 'umpire' ? (req.cancelled ? 'Cancelled' : 'Ended') : `Resolved by ${req.resolved_by}`;
  if (req.acknowledged_at) return `${req.acknowledged_by || 'The organizer'} is on the way`;
  return 'Sent — waiting for the head umpire…';
}

// "Help" in the scorer's tool row (beside Undo / Switch / Stats), where the
// umpire's thumb already is during a match. Red and pulsing once called.
export function HelpTool({ active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={active ? 'Help called — see status' : 'Call the head umpire or start a medical timeout'}
      className={`relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-extrabold ${press} ${
        active ? 'bg-rose-500 text-white' : 'bg-rose-500/25 text-rose-100'
      }`}
    >
      <LifeBuoy size={17} />
      <span className="max-w-full truncate">{active ? 'Help called' : 'Help'}</span>
      {active && <span className="absolute right-1.5 top-1.5 h-2 w-2 animate-ping rounded-full bg-white" />}
    </button>
  );
}

// What the umpire sees about their calls: sent / on the way / resolved.
export function HelpStatus({ requests, help, onChanged }) {
  const [busy, setBusy] = useState(null);
  const assist = (requests || []).filter((r) => r.kind === 'assist');
  if (!assist.length) return null;
  const cancel = async (r) => {
    setBusy(r.id);
    try {
      const res = await help.close(r);
      if (res.ok) onChanged();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      {assist.map((r) => (
        <div
          key={r.id}
          className={`flex items-center gap-3 rounded-2xl px-4 py-3 text-left ${r.queued ? 'bg-amber-500/25' : r.resolved_at ? 'bg-emerald-500/15' : r.acknowledged_at ? 'bg-sky-500/20' : 'bg-rose-500/20'}`}
          role="status"
        >
          {r.queued ? <CloudOff size={20} className="shrink-0 text-amber-200" /> : r.resolved_at ? <CheckCircle2 size={20} className="shrink-0 text-emerald-300" /> : <LifeBuoy size={20} className={`shrink-0 ${r.acknowledged_at ? 'text-sky-200' : 'animate-pulse text-rose-200'}`} />}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-extrabold text-white">{topicLabel(r.topic)}</p>
            <p className="text-xs text-white/75">{statusLine(r)}</p>
          </div>
          {!r.resolved_at && (
            <button type="button" onClick={() => cancel(r)} disabled={busy === r.id} className="shrink-0 text-xs font-semibold text-white/70 underline">
              {busy === r.id ? 'Cancelling…' : r.acknowledged_at ? 'Sorted' : 'Cancel'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// Call the head umpire (pick what it's about) or start a medical timeout.
export function HelpSheet({ help, teams, medicalMinutes = MEDICAL_MINUTES, requests, onChanged, onClose }) {
  const [topic, setTopic] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const openAssist = (requests || []).find((r) => r.kind === 'assist' && !r.resolved_at);
  const inMatch = Boolean(teams);

  const send = async (kind, opts) => {
    setBusy(true);
    setError(null);
    try {
      const team_name = kind === 'medical' ? teams?.[opts.team]?.name || `Team ${opts.team}` : null;
      const out = await help.request(kind, { ...opts, team_name, minutes: kind === 'medical' ? medicalMinutes : null });
      if (out.ok) {
        navigator.vibrate?.(80);
        onChanged(out.res || null);
        if (kind === 'medical') onClose();
      } else setError(out.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="Help">
      <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-3xl bg-[#111827] p-5 text-white shadow-2xl landscape:max-w-3xl landscape:p-4">
        <div className="mb-4 flex items-center justify-between">
          <p className="flex items-center gap-2 text-lg font-extrabold">
            <LifeBuoy size={20} className="text-rose-300" /> Need help?
          </p>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10">
            <X size={18} />
          </button>
        </div>

        <HelpStatus requests={requests} help={help} onChanged={() => onChanged(null)} />
        <div className={inMatch ? "landscape:mt-3 landscape:grid landscape:grid-cols-2 landscape:items-start landscape:gap-4" : ""}>
        {inMatch && (
          <div className="mt-3 rounded-2xl border border-sky-400/30 bg-sky-500/10 p-4 landscape:mt-0">
            <p className="flex items-center gap-2 text-sm font-extrabold">
              <HeartPulse size={17} className="text-sky-300" /> Medical timeout · {medicalMinutes} min
            </p>
            <p className="mt-1 text-xs text-white/65">Play stops and the countdown starts. The organizer and head umpire are told right away.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {['A', 'B'].map((side) => (
                <button
                  key={side}
                  type="button"
                  disabled={busy}
                  onClick={() => send('medical', { team: side })}
                  className={`min-h-14 rounded-xl bg-sky-500/25 px-3 text-sm font-bold hover:bg-sky-500/35 ${press}`}
                >
                  {teams[side]?.name || `Team ${side}`}
                </button>
              ))}
            </div>
          </div>
        )}
          <div>
        {!openAssist && (
          <>
            <p className="mb-2 mt-3 text-sm font-bold landscape:mt-0">Call the head umpire — what&rsquo;s it about?</p>
            <div className="grid grid-cols-2 gap-2">
              {ASSIST_TOPICS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  disabled={busy}
                  onClick={() => setTopic(t.key)}
                  className={`min-h-12 rounded-xl px-3 text-sm font-bold ${press} ${topic === t.key ? 'bg-[#e4f14a] text-ink-900' : 'bg-white/10 hover:bg-white/15'} ${t.key === 'other' ? 'col-span-2' : ''}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {topic && (
              <div className="mt-3 flex gap-2">
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value.slice(0, 120))}
                  placeholder="Short note (optional)"
                  aria-label="Note for the head umpire"
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-white/15 bg-white/10 px-3 text-base placeholder:text-white/40 outline-none focus:border-[#e4f14a]"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => send('assist', { topic, note })}
                  className={`flex min-h-12 shrink-0 items-center gap-1.5 rounded-xl bg-rose-500 px-4 text-sm font-extrabold ${press}`}
                >
                  {busy ? <Loader2 size={16} className="animate-spin" /> : <LifeBuoy size={16} />} Call
                </button>
              </div>
            )}
          </>
        )}

          </div>
        </div>
        {error && <p className="mt-3 text-sm font-semibold text-amber-200">{error}</p>}
      </div>
    </div>
  );
}

// Full screen over the scorer while a medical timeout runs.
export function MedicalOverlay({ help, request, skewMs, onEnded }) {
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const left = medicalLeft(request, now, skewMs);
  const over = left < 0;

  const end = async () => {
    setBusy(true);
    try {
      const res = await help.close(request);
      if (res.ok) onEnded();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[75] flex flex-col items-center justify-center gap-2 bg-[#0b1120]/95 p-6 text-center text-white" role="dialog" aria-modal="true" aria-label="Medical timeout">
      <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-sky-300">
        <HeartPulse size={18} /> Medical timeout
      </p>
      <p className="text-xl font-extrabold">{request.team_name || `Team ${request.team}`}</p>
      <p className={`text-7xl font-black tabular-nums ${over ? 'text-rose-400' : 'text-white'}`}>{over ? `+${formatClock(-left)}` : formatClock(left)}</p>
      <p className={`text-sm font-semibold ${over ? 'text-rose-300' : 'text-white/60'}`}>{over ? 'Time is up — tell the head umpire' : `left of ${request.minutes || MEDICAL_MINUTES} minutes`}</p>
      {request.acknowledged_at && <p className="text-xs text-sky-200">{request.acknowledged_by} has seen it</p>}
      {request.queued && (
        <p className="mt-1 flex items-center gap-1.5 rounded-full bg-amber-500/25 px-3 py-1 text-xs font-semibold text-amber-100">
          <CloudOff size={13} /> No signal — the head umpire is told as soon as it&rsquo;s back
        </p>
      )}
      <button type="button" onClick={end} disabled={busy} className={`mt-6 flex min-h-14 w-full max-w-sm items-center justify-center gap-2 rounded-2xl bg-[#e4f14a] px-4 text-base font-extrabold text-ink-900 ${press} disabled:opacity-60`}>
        {busy ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} />} End timeout — resume play
      </button>
    </div>
  );
}

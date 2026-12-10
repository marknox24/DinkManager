import { useState } from 'react';
import { useNow } from '../../hooks/useNow';
import { Coffee, Loader2, Play } from 'lucide-react';
import { umpireEndAway, umpireSetAway } from '../../data/umpirePhoneApi';
import { AWAY_REASONS, awayReason, awayTimer, formatClock } from '../../utils/umpirePhone';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// Waiting screen: "Take a break" opens the reasons. The organizer sees the
// reason and a running timer, and can't send a match until "I'm back".
export function TakeBreak({ session, onAway }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const start = async (key) => {
    setBusy(true);
    setError(null);
    try {
      const res = await umpireSetAway(session, key, key === 'other' ? note : null);
      if (res?.ok) onAway(res);
      else if (res?.error === 'busy') setError('Finish your match first.');
      else if (res?.error === 'signed_out') onAway(null);
      else setError("Couldn't start the break. Try again.");
    } catch {
      setError('No connection — try again in a moment.');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-sm font-bold text-white/85 ${press}`}
      >
        <Coffee size={16} /> Take a break
      </button>
    );
  }

  return (
    <div className="mt-4 rounded-2xl border border-white/15 bg-white/[0.06] p-4 text-left">
      <p className="text-sm font-extrabold text-white">What kind of break?</p>
      <p className="mt-0.5 text-xs text-white/60">The organizer sees your timer and won&rsquo;t send you a match until you tap I&rsquo;m back.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {AWAY_REASONS.map((r) => (
          <button
            key={r.key}
            type="button"
            disabled={busy}
            onClick={() => (r.key === 'other' ? setReason('other') : start(r.key))}
            className={`flex min-h-16 flex-col items-start justify-center rounded-xl px-3 py-2 text-left ${press} ${
              reason === r.key ? 'bg-[#e4f14a] text-ink-900' : 'bg-white/10 text-white hover:bg-white/15'
            } ${r.key === 'other' ? 'col-span-2' : ''}`}
          >
            <span className="text-base font-black">{r.label}</span>
            <span className={`text-[11px] ${reason === r.key ? 'text-ink-700' : 'text-white/60'}`}>
              {r.long} · about {r.minutes} min
            </span>
          </button>
        ))}
      </div>
      {reason === 'other' && (
        <div className="mt-3 flex gap-2">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 60))}
            placeholder="Reason (optional)"
            aria-label="Reason for the break"
            className="min-h-12 min-w-0 flex-1 rounded-xl border border-white/15 bg-white/10 px-3 text-base text-white placeholder:text-white/40 outline-none focus:border-[#e4f14a]"
          />
          <button type="button" disabled={busy} onClick={() => start('other')} className={`min-h-12 shrink-0 rounded-xl bg-[#e4f14a] px-4 text-sm font-extrabold text-ink-900 ${press}`}>
            Start
          </button>
        </div>
      )}
      {busy && (
        <p className="mt-3 flex items-center gap-2 text-xs text-white/60">
          <Loader2 size={13} className="animate-spin" /> Starting your break…
        </p>
      )}
      {error && <p className="mt-3 text-xs font-semibold text-amber-200">{error}</p>}
      <button type="button" onClick={() => setOpen(false)} disabled={busy} className="mt-3 w-full text-center text-xs font-semibold text-white/55 underline">
        Cancel
      </button>
    </div>
  );
}

// On a break: what it is, how long so far, and "I'm back".
export function AwayScreen({ session, away, skewMs, onBack }) {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const r = awayReason(away.reason);
  const t = awayTimer(away, now, skewMs);

  const back = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await umpireEndAway(session);
      if (res?.ok) onBack();
      else setError("Couldn't end the break. Try again.");
    } catch {
      setError('No connection — try again in a moment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-3xl border border-white/10 bg-white/[0.04] p-6 text-center">
      <p className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#e4f14a]">
        <Coffee size={14} /> On a break
      </p>
      <p className="mt-2 text-4xl font-black">{r.label}</p>
      <p className="text-sm text-white/60">{away.note || r.long}</p>
      <p className={`mt-5 text-6xl font-black tabular-nums ${t?.over ? 'text-amber-300' : 'text-white'}`} aria-live="off">
        {formatClock(t?.elapsed ?? 0)}
      </p>
      <p className={`mt-1 text-sm font-semibold ${t?.over ? 'text-amber-200' : 'text-white/55'}`}>
        {t?.over ? `Over the planned ${r.minutes} min by ${formatClock(t.overBy)}` : `Planned: about ${away.planned_minutes ?? r.minutes} min`}
      </p>
      {away.set_by === 'organizer' && <p className="mt-3 text-xs text-white/55">The organizer marked you on a break.</p>}
      <button
        type="button"
        onClick={back}
        disabled={busy}
        className={`mt-6 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#e4f14a] px-4 text-base font-extrabold text-ink-900 ${press} disabled:opacity-60`}
      >
        {busy ? <Loader2 size={18} className="animate-spin" /> : <Play size={18} />} I&rsquo;m back — ready for a match
      </button>
      {error && <p className="mt-3 text-xs font-semibold text-amber-200">{error}</p>}
      <p className="mt-4 text-xs text-white/45">You won&rsquo;t be sent a match until you tap I&rsquo;m back.</p>
    </div>
  );
}

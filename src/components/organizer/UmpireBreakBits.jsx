import { useEffect, useRef, useState } from 'react';
import { BellRing, Coffee, Play, WifiOff, Zap } from 'lucide-react';
import { useUmpireDesk } from '../../hooks/useUmpireDesk';
import { useToast } from '../../context/ToastContext';
import { AWAY_REASONS, awayReason, awayTimer, formatClock, phoneSignal } from '../../utils/umpirePhone';

// "CR · 3:12": amber while within the planned time, rose once it runs over.
export function AwayChip({ away, now, size = 'sm' }) {
  const t = awayTimer(away, now);
  const r = awayReason(away.reason);
  const tone = t?.over ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800';
  const text = size === 'xs' ? 'text-[10px]' : 'text-[11px]';
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 font-bold tabular-nums ${text} ${tone}`}
      title={`${r.long}${away.note ? ` — ${away.note}` : ''} · planned ${away.planned_minutes ?? r.minutes} min${t?.over ? ` · over by ${formatClock(t.overBy)}` : ''}`}
    >
      <Coffee size={size === 'xs' ? 10 : 11} /> {r.label} · {formatClock(t?.elapsed ?? 0)}
      {t?.over && <span className="font-extrabold">+{formatClock(t.overBy)}</span>}
    </span>
  );
}

// Organizer's Break / End break control for one umpire.
export function BreakButton({ name, away, disabled, disabledReason, onStart, onEnd }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const base = 'flex items-center gap-1 rounded-full bg-white px-2.5 py-1.5 text-[11px] font-bold shadow-sm ring-1 transition sm:px-3';

  if (away) {
    return (
      <button type="button" onClick={onEnd} aria-label={`End ${name}'s break`} className={`${base} text-emerald-700 ring-emerald-200 hover:bg-emerald-50`}>
        <Play size={11} /> <span className="hidden sm:inline">End break</span>
      </button>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        title={disabled ? disabledReason : 'Put on a break'}
        aria-label={`Put ${name} on a break`}
        aria-expanded={open}
        className={`${base} text-amber-700 ring-amber-200 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <Coffee size={11} /> <span className="hidden sm:inline">Break</span>
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-48 origin-top-right rounded-xl border border-ink-100 bg-white p-1 shadow-lg">
          {AWAY_REASONS.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => {
                setOpen(false);
                onStart(r);
              }}
              className="flex w-full items-baseline justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-ink-50"
            >
              <span className="text-sm font-bold text-ink-900">{r.label}</span>
              <span className="text-[11px] text-ink-500">{r.long} · {r.minutes}m</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Match List: every umpire at a glance — free, on a court, or on a break with
// its timer — so the organizer knows who can take the next match.
// The event's auto-assign switch: at 9 of 11 (two points from game point)
// a free umpire is lined up for that court's next match, and it goes to
// their phone when the game ends.
export function AutoAssignSwitch({ compact = false }) {
  const { autoAssign, setAutoAssign, enabled } = useUmpireDesk();
  const { pushToast } = useToast();
  const [saving, setSaving] = useState(false);
  if (!enabled) return null;
  const toggle = async () => {
    setSaving(true);
    try {
      const on = await setAutoAssign(!autoAssign);
      pushToast(on ? 'Auto-assign on: a free umpire is lined up at 9 of 11' : 'Auto-assign off', 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={autoAssign}
      aria-label="Auto-assign next umpire"
      disabled={saving}
      onClick={toggle}
      title="At 9 of 11 (two points from game point) a free umpire is lined up for that court's next match; it goes to their phone when the game ends."
      className={`flex shrink-0 items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] font-bold normal-case tracking-normal transition-colors duration-150 disabled:opacity-60 ${
        autoAssign ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-ink-200 bg-white text-ink-600'
      }`}
    >
      <Zap size={12} className={autoAssign ? 'text-emerald-600' : 'text-ink-400'} />
      {compact ? <span className="hidden sm:inline">Auto-assign</span> : 'Auto-assign next umpire'}
      <span className={`relative h-4 w-7 rounded-full transition-colors duration-150 ${autoAssign ? 'bg-emerald-500' : 'bg-ink-300'}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform duration-150 ${autoAssign ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
      </span>
    </button>
  );
}

// "Remind until seen": a new match buzzes the umpire's phone 5 times (3 s
// apart); if they still haven't answered, the server reminds them after
// 1 min, then every 2 min, for this long. Off = the 5 buzzes only.
export const REMINDER_CHOICES = [
  { value: 0, label: 'Off' },
  { value: 5, label: '5 min' },
  { value: 10, label: '10 min' },
  { value: 15, label: '15 min' },
];
export function ReminderMinutesPicker() {
  const { reminderMinutes, setReminderMinutes, enabled } = useUmpireDesk();
  const { pushToast } = useToast();
  const [saving, setSaving] = useState(false);
  if (!enabled) return null;
  const change = async (e) => {
    const minutes = Number(e.target.value);
    setSaving(true);
    try {
      await setReminderMinutes(minutes);
      pushToast(minutes === 0 ? 'Reminders off — each new match still buzzes the phone 5 times' : `Phones are reminded for up to ${minutes} min until the umpire answers`, 'success');
    } catch (err) {
      pushToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <label
      className="flex shrink-0 items-center gap-1.5 rounded-full border border-ink-200 bg-white py-1 pl-2.5 pr-1.5 text-[11px] font-bold text-ink-600"
      title="A new match buzzes the umpire's phone 5 times, 3 seconds apart. If they still don't answer, it buzzes again after 1 minute, then every 2 minutes, for this long. Off = the 5 buzzes only."
    >
      <BellRing size={12} className="text-ink-400" />
      <span className="whitespace-nowrap">Remind</span>
      <select
        value={reminderMinutes}
        onChange={change}
        disabled={saving}
        aria-label="Remind umpires until they answer"
        className="cursor-pointer rounded-full bg-ink-50 px-1.5 py-0.5 text-[11px] font-bold text-ink-800 outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:opacity-60"
      >
        {REMINDER_CHOICES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function UmpireStatusStrip({ umpires, liveMatches, awayById, now }) {
  const { onDeck, phones, skewMs } = useUmpireDesk();
  const quietIds = new Set(phones.filter((p) => phoneSignal(p.last_seen_at, now, skewMs).quiet).map((p) => p.umpire_id));
  if (!umpires?.length) return null;
  const courtOf = new Map(liveMatches.filter((m) => m.umpire_name).map((m) => [m.umpire_name, m.court]));
  const nextCourtOf = new Map(onDeck.filter((d) => d.status === 'waiting').map((d) => [d.umpire_id, d.court]));
  // Free first, then lined up for a court, on a court, on a break.
  const rank = (u) => (awayById.has(u.id) ? 3 : courtOf.has(u.name) ? 2 : nextCourtOf.has(u.id) ? 1 : 0);
  const sorted = [...umpires].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const free = sorted.filter((u) => rank(u) === 0).length;
  const upNext = sorted.filter((u) => rank(u) === 1).length;
  const away = sorted.filter((u) => rank(u) === 3).length;

  // One line: label and counts, the umpire chips (scrolling sideways), then
  // the auto-assign switch, so it doesn't push the live cards further down.
  return (
    <div className="mb-3 flex items-center gap-2 rounded-2xl border border-ink-100 bg-white py-1.5 pl-3 pr-1.5 shadow-sm">
      <div className="shrink-0 leading-tight">
        <span className="block text-[11px] font-bold uppercase tracking-wide text-ink-500">Umpires</span>
        <span className="block whitespace-nowrap text-[10px] font-semibold text-ink-400">
          {free} free{upNext ? ` · ${upNext} next` : ''}{away ? ` · ${away} break` : ''}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none]">
        {sorted.map((u) => {
          const a = awayById.get(u.id);
          const court = courtOf.get(u.name);
          return (
            <span key={u.id} className="flex shrink-0 items-center gap-1.5 rounded-full border border-ink-100 bg-ink-50/70 py-0.5 pl-2.5 pr-1 text-xs font-semibold text-ink-800">
              {u.name}
              {a ? (
                <AwayChip away={a} now={now} size="xs" />
              ) : court != null ? (
                <span
                  className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${quietIds.has(u.id) ? 'bg-amber-100 text-amber-800' : 'bg-brand-100 text-brand-700'}`}
                  title={quietIds.has(u.id) ? 'No signal from their phone' : undefined}
                >
                  {quietIds.has(u.id) && <WifiOff size={10} />}
                  Court {court}
                </span>
              ) : nextCourtOf.has(u.id) ? (
                <span className="rounded-full bg-[#eef6b8] px-2 py-0.5 text-[10px] font-bold text-lime-900">Next · Court {nextCourtOf.get(u.id)}</span>
              ) : (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">Free</span>
              )}
            </span>
          );
        })}
      </div>
      <span className="shrink-0">
        <AutoAssignSwitch compact />
      </span>
    </div>
  );
}

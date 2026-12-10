import { useState } from 'react';
import { BellRing, CheckCircle2, Footprints, HeartPulse, LifeBuoy, Repeat, UserCheck, UserX, X } from 'lucide-react';
import { respondOnDeck, respondUmpireRequest } from '../../data/umpirePhoneApi';
import { useUmpireDesk } from '../../hooks/useUmpireDesk';
import { useNow } from '../../hooks/useNow';
import { useToast } from '../../context/ToastContext';
import { formatClock, liveScoreLabel, medicalLeft, onDeckKey, onDeckTitle, requestTitle } from '../../utils/umpirePhone';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';
const SENT_VISIBLE_MS = 30000;

function RequestCard({ req, now, skewMs, onRespond, busy }) {
  const medical = req.kind === 'medical';
  const ago = formatClock((now + skewMs - Date.parse(req.created_at)) / 1000);
  const left = medical ? medicalLeft(req, now, skewMs) : null;
  return (
    <div
      role="alert"
      className={`pointer-events-auto rounded-2xl border bg-white p-3 shadow-lg ${medical ? 'border-sky-300' : req.acknowledged_at ? 'border-amber-300' : 'border-rose-300'}`}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${medical ? 'bg-sky-100 text-sky-700' : 'bg-rose-100 text-rose-600'} ${
            !req.acknowledged_at ? 'animate-pulse' : ''
          }`}
        >
          {medical ? <HeartPulse size={18} /> : <LifeBuoy size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-extrabold text-ink-900">{requestTitle(req)}</p>
          <p className="text-xs text-ink-500">
            {req.umpire_name} · {ago} ago
            {req.acknowledged_at && <span className="font-semibold text-amber-700"> · {req.acknowledged_by} on the way</span>}
          </p>
          {req.team_a_name && (
            <p className="mt-1 text-xs font-semibold text-ink-700">
              {req.category_name ? `${req.category_name}: ` : ''}
              {req.team_a_name} vs {req.team_b_name}
              {req.live_score && <span className="ml-1 rounded bg-emerald-50 px-1.5 py-0.5 font-bold tabular-nums text-emerald-700">{liveScoreLabel(req.live_score, { doubles: true })}</span>}
            </p>
          )}
          {req.note && <p className="mt-1 rounded-lg bg-ink-50 px-2 py-1 text-xs text-ink-700">“{req.note}”</p>}
          {medical && (
            <p className={`mt-1 text-sm font-black tabular-nums ${left < 0 ? 'text-rose-600' : 'text-sky-700'}`}>
              {left < 0 ? `Over by ${formatClock(-left)}` : `${formatClock(left)} left of ${req.minutes || 15} min`}
            </p>
          )}
        </div>
      </div>
      <div className="mt-2.5 flex gap-2">
        {!req.acknowledged_at && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onRespond(req, 'ack')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full bg-ink-900 px-3 py-2 text-xs font-bold text-white ${press} disabled:opacity-50`}
          >
            <Footprints size={13} /> {medical ? 'Seen' : 'On my way'}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onRespond(req, 'resolve')}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 ${press} disabled:opacity-50`}
        >
          <CheckCircle2 size={13} /> {medical ? 'End timeout' : 'Resolved'}
        </button>
      </div>
    </div>
  );
}

// Auto-assign line-up: who takes a court next. Waiting → "Pick another" /
// "OK"; nobody free → "Cancel" / "OK"; sent → "OK".
function OnDeckCard({ d, onRespond, onDismiss, busy }) {
  const waiting = d.status === 'waiting';
  const none = d.status === 'no_umpire';
  const score = liveScoreLabel(d.from_score, { doubles: false });
  return (
    <div role="alert" className={`pointer-events-auto rounded-2xl border bg-white p-3 shadow-lg ${none ? 'border-amber-300' : 'border-emerald-300'}`}>
      <div className="flex items-start gap-2.5">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${none ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
          {none ? <UserX size={18} /> : <UserCheck size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-extrabold text-ink-900">{onDeckTitle(d)}</p>
          <p className="mt-0.5 text-xs font-semibold text-ink-700">
            {d.category_name ? `${d.category_name}: ` : ''}
            {d.team_a_name} vs {d.team_b_name}
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {waiting && (
              <>
                {score ? <>Lined up at <span className="font-bold tabular-nums text-ink-700">{score}</span>. </> : null}
                Their phone says &ldquo;You&rsquo;re up next&rdquo;; the match goes to it when this game ends.
              </>
            )}
            {none && 'Every umpire is busy or on a break. It goes to the first one free when this game ends — or start it yourself.'}
            {d.status === 'sent' && `Now live${d.court ? ` on Court ${d.court}` : ''}.`}
          </p>
        </div>
        <button type="button" onClick={() => onDismiss(d)} className="-mr-1 -mt-1 rounded-full p-1 text-ink-400 hover:text-ink-700" aria-label="Dismiss">
          <X size={14} />
        </button>
      </div>
      {(waiting || none) && (
        <div className="mt-2.5 flex gap-2">
          {waiting && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onRespond(d, 'reassign')}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-2 text-xs font-bold text-ink-800 ${press} disabled:opacity-50`}
            >
              <Repeat size={13} /> Pick another
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => onRespond(d, 'cancel')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 py-2 text-xs font-bold text-ink-600 ${press} disabled:opacity-50`}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onDismiss(d)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full bg-ink-900 px-3 py-2 text-xs font-bold text-white ${press}`}
          >
            OK
          </button>
        </div>
      )}
    </div>
  );
}

// Help calls and medical timeouts from umpire phones, floating over every
// event page for the organizer and staff who handle umpires or the match
// list. "On my way" tells the umpire someone is coming.
export default function UmpireRequestAlerts() {
  const { requests, onDeck, skewMs, refresh } = useUmpireDesk();
  const now = useNow(1000);
  const { pushToast } = useToast();
  const [busyId, setBusyId] = useState(null);
  const [dismissed, setDismissed] = useState(() => new Set());
  const [permission, setPermission] = useState(() => ('Notification' in window ? Notification.permission : 'unsupported'));
  const open = requests.filter((r) => !r.resolved_at);
  // Line-ups until OK'd. A "sent" notice is only news for a moment — with
  // auto-assign handing over courts all day they'd pile up — so it fades
  // after 30 s, and each court shows only its newest one.
  const newestSent = new Map();
  for (const d of onDeck) {
    if (d.status === 'sent' && (!newestSent.has(d.court) || Date.parse(d.updated_at) > Date.parse(newestSent.get(d.court).updated_at))) newestSent.set(d.court, d);
  }
  const deck = onDeck.filter(
    (d) =>
      d.status !== 'cancelled' &&
      !dismissed.has(onDeckKey(d)) &&
      !(d.status === 'sent' && (newestSent.get(d.court) !== d || now + skewMs - Date.parse(d.updated_at) > SENT_VISIBLE_MS))
  );
  if (!open.length && !deck.length) return null;

  const dismiss = (d) => setDismissed((s) => new Set(s).add(onDeckKey(d)));
  const respondDeck = async (d, action) => {
    setBusyId(d.id);
    try {
      const res = await respondOnDeck(d.id, action);
      if (res?.ok === false) pushToast(res.error, 'error');
      else if (action === 'reassign') pushToast(`Court ${d.court}: ${res.umpire_name} is up next instead`, 'success');
      await refresh();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const respond = async (req, action) => {
    setBusyId(req.id);
    try {
      await respondUmpireRequest(req.id, action);
      await refresh();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-h-[70vh] w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 overflow-y-auto">
      {open.map((r) => (
        <RequestCard key={r.id} req={r} now={now} skewMs={skewMs} busy={busyId === r.id} onRespond={respond} />
      ))}
      {deck.map((d) => (
        <OnDeckCard key={onDeckKey(d)} d={d} busy={busyId === d.id} onRespond={respondDeck} onDismiss={dismiss} />
      ))}
      {permission === 'default' && (
        <button
          type="button"
          onClick={() => Notification.requestPermission().then(setPermission)}
          className="pointer-events-auto flex items-center justify-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-[11px] font-bold text-brand-700 shadow"
        >
          <BellRing size={12} /> Alert me even when this tab is in the background
        </button>
      )}
    </div>
  );
}

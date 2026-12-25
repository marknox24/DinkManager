import { useState } from 'react';
import { Activity, BellRing, ChevronRight, Flag, Pause, Play, Smartphone, Square, WifiOff, X } from 'lucide-react';
import { hasLiveScore } from '../scoring/useLiveScore';
import { alertStatusLine, formatClock, liveScoreLabel, phoneSignal } from '../../utils/umpirePhone';
import { useUmpireDesk } from '../../hooks/useUmpireDesk';
import { liveElapsedSeconds, teamLabel } from '../../utils/match';
import { formatElapsed } from '../../utils/format';
import { matchLevelLabel } from '../../data/playoffApi';
import { teamWithLineup } from '../../utils/teamRoster';
import { slotLabel } from '../../utils/teamTies';
import TransferBadge from './TransferBadge';
import FinishMatchModal from './FinishMatchModal';
import PhoneMatchModal from './PhoneMatchModal';

const shortTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// Shared live-match card — used on both the Brackets page and the Match List
// page so pause/resume/cancel/finish behavior only lives in one place. Kept
// compact so 3-4 fit per row without pushing the schedule far down the page.
export default function LiveMatchCard({ match, now, categoryName, onTogglePause, onCancel, onFinish, onForfeit, onScoreLive, onPhoneChanged }) {
  // Finish opens a full score window (FinishMatchModal): each team's name
  // in large type with its own score box, instead of two tiny boxes here.
  const [isFinishing, setIsFinishing] = useState(false);

  const elapsed = liveElapsedSeconds(match, now);
  // Team Event: which of the tie's three matches, and who is playing it.
  const levelText = match.tie_slot ? `${matchLevelLabel(match)} · ${slotLabel(match.tie_slot)}` : matchLevelLabel(match);
  const nameA = match.tie_slot ? teamWithLineup(match.team_a?.player1_name, match.lineup_a) : teamLabel(match.team_a);
  const nameB = match.tie_slot ? teamWithLineup(match.team_b?.player1_name, match.lineup_b) : teamLabel(match.team_b);
  const isPaused = !match.running_since;

  const openFinish = () => setIsFinishing(true);
  // Matches sent to an umpire's phone show its live score instead of the
  // on-this-device scorer (the organizer can still Finish to override).
  const phoneScored = Boolean(match.umpire_stage);
  const phoneLabel = liveScoreLabel(match.live_score, { doubles: Boolean(match.tie_slot || match.team_a?.player2_name || match.team_b?.player2_name) });
  // Has the phone gone quiet (no signal)? From the umpire desk poll.
  const { phones, skewMs } = useUmpireDesk();
  const phone = phoneScored ? phones.find((p) => p.match_id === match.id) : null;
  const signal = phoneSignal(phone?.last_seen_at, now, skewMs);
  const gameOver = Boolean(match.live_score?.over);
  // The server's alert to the phone: sent / seen / reminding (until scoring starts).
  const [phoneOpen, setPhoneOpen] = useState(false);
  const alertLine = phoneScored && !phoneLabel ? alertStatusLine(phone?.alert ?? null, phone?.devices ?? 0, { formatTime: shortTime }) : null;
  const alertTone = { ok: 'bg-emerald-50 text-emerald-700', warn: 'bg-amber-50 text-amber-800', muted: 'bg-ink-50 text-ink-600' };

  const handleSave = async (sA, sB) => {
    await onFinish(match, sA, sB);
    setIsFinishing(false);
  };

  // Compact on purpose: an event can have 10+ courts live at once, and the
  // organizer still has to reach the schedule below to start the next match.
  // The clock rides in the header, "Score live" is a link on the court line.
  const canScoreLive = Boolean(onScoreLive) && !isFinishing && !phoneScored;
  return (
    <div
      className={`@container relative flex h-full flex-col overflow-hidden rounded-xl border bg-white px-2.5 pb-2.5 pt-3 shadow-sm ${
        isPaused ? 'border-ink-200' : 'border-brand-300'
      }`}
    >
      <div className={`absolute inset-x-0 top-0 h-1 ${isPaused ? 'bg-ink-300' : 'bg-brand-600'}`} />

      <div className="flex items-center justify-between gap-1.5">
        <span className="min-w-0 truncate text-[10px] font-bold text-brand-700" title={`${categoryName}: ${levelText}`}>
          {categoryName}: {levelText}
        </span>
        <span
          className={`flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[11px] font-black tabular-nums ${
            isPaused ? 'bg-ink-100 text-ink-500' : 'bg-brand-100 text-brand-700'
          }`}
          title={isPaused ? 'Paused' : 'Live'}
        >
          {isPaused ? <Pause size={9} /> : <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand-600" />}
          {formatElapsed(elapsed)}
        </span>
      </div>

      <div className="mt-1 line-clamp-2 text-[11px] font-bold leading-snug text-ink-900" title={`${nameA} vs ${nameB}`}>
        {nameA} <span className="font-medium text-ink-400">vs</span> {nameB}
      </div>
      {(match.transfer_id || match.team_a?.transferred_in_at || match.team_b?.transferred_in_at) && (
        <div className="mt-1 flex">
          <TransferBadge />
        </div>
      )}
      <div className="mt-0.5 flex items-center justify-between gap-1.5 text-[10px] text-ink-500">
        <span className="min-w-0 truncate">
          <span className="font-bold text-ink-700">{match.court ? `Court ${match.court}` : 'Court —'}</span>
          {match.umpire_name ? ` · ${match.umpire_name}` : ''}
        </span>
        {canScoreLive && (
          <button
            onClick={() => onScoreLive(match)}
            className="flex shrink-0 items-center gap-0.5 rounded-md px-1 py-0.5 font-bold text-brand-700 transition-[background-color,transform] duration-150 ease-out hover:bg-brand-50 active:scale-[0.97]"
          >
            <Activity size={10} /> {hasLiveScore(match.id) ? 'Resume' : 'Score live'}
          </button>
        )}
      </div>

      {phoneScored && (
        <button
          type="button"
          onClick={() => setPhoneOpen(true)}
          className={`mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-bold transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] ${
            phoneLabel ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' : `${alertTone[alertLine.tone]} hover:brightness-95`
          }`}
          title="The umpire's phone: alerts, resend, change umpire, take back"
        >
          {phoneLabel ? <Smartphone size={11} className="shrink-0" /> : <BellRing size={11} className="shrink-0" />}
          {phoneLabel ? (
            <span className="truncate tabular-nums">
              {phoneLabel}
              {match.live_score?.over ? ' · signing' : ''}
            </span>
          ) : (
            <span className="truncate">{alertLine.text}</span>
          )}
          <ChevronRight size={11} className="-mr-0.5 shrink-0 opacity-60" />
        </button>
      )}
      {phoneOpen && <PhoneMatchModal match={match} onClose={() => setPhoneOpen(false)} onChanged={onPhoneChanged} />}
      {phoneScored && signal.quiet && (
        <div
          role="status"
          className={`mt-1 flex items-start gap-1.5 rounded-lg px-2 py-1 text-[11px] font-bold leading-snug ${gameOver ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'}`}
          title="The umpire's phone hasn't checked in. Its score is kept on the phone and sent when the signal is back."
        >
          <WifiOff size={11} className="mt-0.5 shrink-0" />
          <span>
            {gameOver
              ? `Game over, result not sent yet — no signal from the phone for ${formatClock(signal.seconds)}. Walk over, or Finish with the score.`
              : `No signal from the phone for ${formatClock(signal.seconds)} — score above may be behind.`}
          </span>
        </div>
      )}

      {isFinishing && <FinishMatchModal match={match} categoryName={categoryName} onSave={handleSave} onClose={() => setIsFinishing(false)} />}

      <div className="mt-auto flex items-center gap-1 pt-1.5 @[11.5rem]:gap-1.5">
        <button
          onClick={() => onTogglePause(match)}
          title={isPaused ? 'Resume' : 'Pause'}
          aria-label={isPaused ? 'Resume match' : 'Pause match'}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-[background-color,transform] duration-150 ease-out active:scale-[0.95] ${
            isPaused ? 'bg-brand-100 text-brand-700 hover:bg-brand-200' : 'bg-ink-100 text-ink-600 hover:bg-ink-200'
          }`}
        >
          {isPaused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <button
          onClick={() => onCancel(match)}
          title="Cancel match"
          aria-label="Cancel match"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-600 transition-[background-color,transform] duration-150 ease-out hover:bg-rose-100 active:scale-[0.95]"
        >
          <X size={12} />
        </button>
        {onForfeit && (
          <button
            onClick={() => onForfeit(match)}
            title="Record forfeit"
            aria-label="Record forfeit"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-600 transition-[background-color,transform] duration-150 ease-out hover:bg-ink-200 active:scale-[0.95]"
          >
            <Flag size={12} />
          </button>
        )}
        <button
          onClick={openFinish}
          className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-brand-600 px-1.5 py-1.5 @[11.5rem]:px-2 text-[11px] font-bold text-white shadow-sm transition-[background-color,transform] duration-150 ease-out hover:bg-brand-700 active:scale-[0.97]"
        >
          <Square size={10} className="hidden shrink-0 @[11.5rem]:block" /> Finish
        </button>
      </div>
    </div>
  );
}

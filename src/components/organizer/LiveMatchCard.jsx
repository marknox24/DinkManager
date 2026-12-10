import { useState } from 'react';
import { Activity, Flag, Pause, Play, Radio, Smartphone, Square, WifiOff, X } from 'lucide-react';
import { hasLiveScore } from '../scoring/useLiveScore';
import { formatClock, liveScoreLabel, phoneSignal } from '../../utils/umpirePhone';
import { useUmpireDesk } from '../../hooks/useUmpireDesk';
import { liveElapsedSeconds, teamLabel } from '../../utils/match';
import { formatElapsed } from '../../utils/format';
import { matchLevelLabel } from '../../data/playoffApi';
import TransferBadge from './TransferBadge';
import FinishMatchModal from './FinishMatchModal';

// Shared live-match card — used on both the Brackets page and the Match List
// page so pause/resume/cancel/finish behavior only lives in one place. Kept
// compact so 3-4 fit per row without pushing the schedule far down the page.
export default function LiveMatchCard({ match, now, categoryName, onTogglePause, onCancel, onFinish, onForfeit, onScoreLive }) {
  // Finish opens a full score window (FinishMatchModal): each team's name
  // in large type with its own score box, instead of two tiny boxes here.
  const [isFinishing, setIsFinishing] = useState(false);

  const elapsed = liveElapsedSeconds(match, now);
  const isPaused = !match.running_since;

  const openFinish = () => setIsFinishing(true);
  // Matches sent to an umpire's phone show its live score instead of the
  // on-this-device scorer (the organizer can still Finish to override).
  const phoneScored = Boolean(match.umpire_stage);
  const phoneLabel = liveScoreLabel(match.live_score, { doubles: Boolean(match.team_a?.player2_name || match.team_b?.player2_name) });
  // Has the phone gone quiet (no signal)? From the umpire desk poll.
  const { phones, skewMs } = useUmpireDesk();
  const phone = phoneScored ? phones.find((p) => p.match_id === match.id) : null;
  const signal = phoneSignal(phone?.last_seen_at, now, skewMs);
  const gameOver = Boolean(match.live_score?.over);

  const handleSave = async (sA, sB) => {
    await onFinish(match, sA, sB);
    setIsFinishing(false);
  };

  return (
    <div
      className={`relative overflow-hidden rounded-xl border bg-white p-2.5 shadow-sm transition ${
        isPaused ? 'border-ink-200' : 'border-brand-300'
      }`}
    >
      <div className={`absolute inset-x-0 top-0 h-1 ${isPaused ? 'bg-ink-300' : 'bg-brand-600'}`} />

      <div className="mt-1 flex items-center justify-between gap-1.5">
        <span className="truncate text-[10px] font-bold text-brand-700">
          {categoryName}: {matchLevelLabel(match)}
        </span>
        <span
          className={`flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-extrabold tracking-wide ${
            isPaused ? 'bg-ink-100 text-ink-500' : 'bg-brand-100 text-brand-700'
          }`}
        >
          <Radio size={8} className={isPaused ? '' : 'animate-pulse'} /> {isPaused ? 'PAUSED' : 'LIVE'}
        </span>
      </div>

      <div className="mt-1.5 text-center text-[11px] font-bold leading-snug text-ink-900">
        {teamLabel(match.team_a)} <span className="font-medium text-ink-400">vs</span> {teamLabel(match.team_b)}
      </div>
      {(match.transfer_id || match.team_a?.transferred_in_at || match.team_b?.transferred_in_at) && (
        <div className="mt-1 flex justify-center">
          <TransferBadge />
        </div>
      )}
      <div className="mt-0.5 truncate text-center text-[10px] text-ink-400">
        {match.court ? `Court ${match.court}` : 'Court —'}
        {match.umpire_name ? ` · ${match.umpire_name}` : ''}
      </div>

      <div
        className={`mt-1.5 rounded-lg py-1 text-center font-mono text-lg font-black tabular-nums ${
          isPaused ? 'bg-ink-50 text-ink-500' : 'bg-brand-50 text-brand-700'
        }`}
      >
        {formatElapsed(elapsed)}
      </div>

      {phoneScored && (
        <div className="mt-1.5 flex items-center justify-center gap-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700" title="Scored on the umpire's phone">
          <Smartphone size={11} className="shrink-0" />
          {phoneLabel ? (
            <span className="tabular-nums">
              {phoneLabel}
              {match.live_score?.over ? ' · signing' : ''}
            </span>
          ) : (
            <span>Sent — waiting for umpire</span>
          )}
        </div>
      )}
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

      {onScoreLive && !isFinishing && !phoneScored && (
        <button
          onClick={() => onScoreLive(match)}
          className="mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg border border-brand-200 bg-brand-50 px-2 py-1.5 text-[11px] font-bold text-brand-700 transition hover:bg-brand-100"
        >
          <Activity size={11} /> {hasLiveScore(match.id) ? 'Resume live scoring' : 'Score live'}
        </button>
      )}

      {isFinishing && <FinishMatchModal match={match} categoryName={categoryName} onSave={handleSave} onClose={() => setIsFinishing(false)} />}

      <div className="mt-1.5 flex items-center gap-1.5">
        <button
          onClick={() => onTogglePause(match)}
          title={isPaused ? 'Resume' : 'Pause'}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition ${
            isPaused ? 'bg-brand-100 text-brand-700 hover:bg-brand-200' : 'bg-ink-100 text-ink-600 hover:bg-ink-200'
          }`}
        >
          {isPaused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <button
          onClick={() => onCancel(match)}
          title="Cancel match"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-600 transition hover:bg-rose-100"
        >
          <X size={12} />
        </button>
        {onForfeit && (
          <button
            onClick={() => onForfeit(match)}
            title="Record forfeit"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-600 transition hover:bg-ink-200"
          >
            <Flag size={12} />
          </button>
        )}
        <button
          onClick={openFinish}
          className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-brand-600 px-2 py-1.5 text-[11px] font-bold text-white shadow-sm transition hover:bg-brand-700"
        >
          <Square size={10} /> Finish
        </button>
      </div>
    </div>
  );
}

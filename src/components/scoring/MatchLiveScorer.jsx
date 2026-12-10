import { useState } from 'react';
import ScorerSetup from './ScorerSetup';
import LiveScorer from './LiveScorer';
import { useLiveScore, matchScoreKey } from './useLiveScore';
import { matchLevelLabel } from '../../data/playoffApi';
import { useToast } from '../../context/ToastContext';
import { setupFromMatch } from './setupFromMatch';


// Full-screen rally scorer for a match already live on a court. The rally log
// stays on this device (localStorage, keyed by match); only the final score is
// saved, through the same `onFinish` the court card's Finish button uses.
export default function MatchLiveScorer({ match, categoryName, onFinish, onClose }) {
  const { pushToast } = useToast();
  const { game, state, stats, start, point, fault, timeout, switchEnds, sideOut, setServer, stack, undo, reset } = useLiveScore(matchScoreKey(match.id));
  const [saving, setSaving] = useState(false);
  const title = `${categoryName ? `${categoryName}: ` : ''}${matchLevelLabel(match)}${match.court ? ` · Court ${match.court}` : ''}`;

  const save = async () => {
    setSaving(true);
    try {
      const saved = await onFinish(match, state.score.A, state.score.B);
      // Keep the rally log unless the result was actually taken (a locked
      // event or a rejected write returns without saving).
      if (saved) {
        reset();
        onClose();
      }
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto bg-[#f3f6f8] px-4 pb-10" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
      {!game ? (
        <>
          <p className="mx-auto mb-1 w-full max-w-md text-xs font-bold uppercase tracking-wide text-brand-600">{title}</p>
          <h2 className="mx-auto mb-4 w-full max-w-md text-lg font-extrabold text-ink-900">Score live</h2>
          <ScorerSetup initial={setupFromMatch(match)} lockTeams onStart={start} onCancel={onClose} startLabel="Start scoring" />
        </>
      ) : (
        <LiveScorer
          title={title}
          setup={game.setup}
          state={state}
          stats={stats}
          actions={{ point, fault, timeout, switchEnds, sideOut, setServer, stack }}
          onUndo={undo}
          onExit={onClose}
          gameOverActions={
            <div className="flex flex-col gap-2">
              <button type="button" onClick={save} disabled={saving} className="rounded-xl bg-ink-900 px-4 py-3 text-[15px] font-bold text-white disabled:opacity-60">
                {saving ? 'Saving…' : `Save result ${state.score.A}–${state.score.B}`}
              </button>
              <p className="text-[11px] text-amber-800">Saves the final score to this match, the same as Finish on the court card.</p>
            </div>
          }
        />
      )}
      {game && !state.gameOver && (
        <div className="mx-auto mt-4 w-full max-w-md text-center">
          <button
            type="button"
            onClick={() => {
              if (window.confirm('Discard the rally-by-rally score for this match? The match stays live on its court.')) reset();
            }}
            className="text-xs font-semibold text-ink-400 underline"
          >
            Discard and start over
          </button>
        </div>
      )}
    </div>
  );
}

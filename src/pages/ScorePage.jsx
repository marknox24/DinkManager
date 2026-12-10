import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, History, Plus, RotateCcw, Trash2 } from 'lucide-react';
import Logo from '../components/ui/Logo';
import ScorerSetup from '../components/scoring/ScorerSetup';
import LiveScorer from '../components/scoring/LiveScorer';
import ScoreSummary from '../components/scoring/ScoreSummary';
import { useLiveScore, readHistory, saveToHistory, removeFromHistory } from '../components/scoring/useLiveScore';
import { replay, serveStats } from '../utils/liveScoring';
import useSeo from '../hooks/useSeo';

const KEY = 'dm:scorer-current';

// Standalone rally scorer: no login, no network. The game in progress and the
// history both live on this phone only.
export default function ScorePage() {
  useSeo({ path: '/score', noindex: true, title: 'Pickleball Score Keeper | DinkManager', description: 'Free courtside pickleball scorer: one tap per rally, server 1 and server 2 tracked for you, live serve stats.' });
  const { game, state, stats, start, point, fault, timeout, switchEnds, sideOut, setServer, stack, undo, reset } = useLiveScore(KEY);
  const [history, setHistory] = useState(readHistory);
  const [viewing, setViewing] = useState(null); // history entry
  const [summary, setSummary] = useState(null); // just-finished entry
  const [lastSetup, setLastSetup] = useState(null);

  const finish = () => {
    const entry = { id: String(Date.now()), setup: game.setup, rallies: game.rallies, startedAt: game.startedAt, finishedAt: Date.now() };
    setHistory(saveToHistory(entry));
    setLastSetup(game.setup);
    setSummary(entry);
    reset();
  };

  const shown = summary || viewing;
  let body;
  if (shown) {
    const s = replay(shown.setup, shown.rallies);
    body = (
      <ScoreSummary
        setup={shown.setup}
        state={s}
        stats={serveStats(s.annotated)}
        durationMs={shown.finishedAt - shown.startedAt}
        actions={
          <div className="flex gap-2">
            {summary && (
              <button
                type="button"
                onClick={() => {
                  setSummary(null);
                  start(shown.setup);
                }}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-ink-200 bg-white px-3 py-3 text-sm font-bold text-ink-700"
              >
                <RotateCcw size={15} /> Rematch
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSummary(null);
                setViewing(null);
              }}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-brand-600 px-3 py-3 text-sm font-bold text-white"
            >
              {summary ? <><Plus size={15} /> New game</> : 'Back'}
            </button>
          </div>
        }
      />
    );
  } else if (game) {
    body = (
      <LiveScorer
        title={`${game.setup.teams.A.name} vs ${game.setup.teams.B.name}`}
        setup={game.setup}
        state={state}
        stats={stats}
          actions={{ point, fault, timeout, switchEnds, sideOut, setServer, stack }}
        onUndo={undo}
        onExit={() => {
          if (window.confirm('Discard this game? The score will be lost.')) reset();
        }}
        gameOverActions={
          <button type="button" onClick={finish} className="rounded-xl bg-ink-900 px-4 py-3 text-[15px] font-bold text-white">
            Finish game
          </button>
        }
      />
    );
  } else {
    body = (
      <>
        <ScorerSetup initial={lastSetup} onStart={start} />
        {history.length > 0 && (
          <section className="mx-auto mt-8 w-full max-w-md">
            <h2 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">
              <History size={13} /> Past games on this phone
            </h2>
            <ul className="divide-y divide-ink-100 overflow-hidden rounded-2xl border border-ink-100 bg-white">
              {history.map((h) => {
                const s = replay(h.setup, h.rallies);
                return (
                  <li key={h.id} className="flex items-center">
                    <button type="button" onClick={() => setViewing(h)} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink-800">
                          {h.setup.teams.A.name} <span className="text-ink-400">vs</span> {h.setup.teams.B.name}
                        </p>
                        <p className="text-[11px] text-ink-400">{new Date(h.finishedAt).toLocaleString()}</p>
                      </div>
                      <span className="font-bold tabular-nums text-ink-900">
                        {s.score.A}–{s.score.B}
                      </span>
                      <ChevronRight size={15} className="text-ink-300" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistory(removeFromHistory(h.id))}
                      className="px-3 py-2.5 text-ink-300 hover:text-rose-500"
                      aria-label="Delete game"
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </>
    );
  }

  return (
    <div className="min-h-dvh bg-[#f3f6f8] px-4 pb-10" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
      {!game && (
        <header className="mx-auto mb-5 flex w-full max-w-md items-center gap-2">
          <Link to="/" className="flex items-center gap-2">
            <Logo size={26} />
          </Link>
          <span className="ml-auto rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-bold text-brand-700">Score keeper</span>
        </header>
      )}
      {body}
    </div>
  );
}

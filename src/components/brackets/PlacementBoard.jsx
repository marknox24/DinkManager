import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { resultTag } from '../../utils/match';
import { boardLayout, tvName } from '../../utils/tvFit';

// The placement round of a Split Double Elimination, on its own: shown on
// the Preview Screen until every placement match is in, before there is an
// Upper or Lower bracket to look at. On the venue TV (`fit`) the cards fill
// the screen with the largest text that fits; on a phone they're a list.
export default function PlacementBoard({ tree, fit = false, liveMatches = [] }) {
  const boxRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!fit || !el) return undefined;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  const matches = (tree.placement[0]?.matches || []).filter((m) => !m.isEmpty);
  const done = matches.filter((m) => m.status === 'completed').length;
  const count = matches.length + (tree.placementBye ? 1 : 0);
  // A doubles name may wrap to two lines.
  const doubles = matches.some((m) => `${m.teamA?.label || ''}${m.teamB?.label || ''}`.includes('&'));
  const { cols, font } = boardLayout({ count, ...size, lines: doubles ? 7 : 5 });

  return (
    <div className={`flex w-full min-w-0 flex-col ${fit ? 'h-full min-h-0' : ''}`}>
      <div className={`flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 ${fit ? 'mb-4 px-1' : 'mb-3'}`}>
        <div>
          <h2 className={`font-display font-extrabold leading-tight text-ink-900 ${fit ? 'text-3xl' : 'text-lg'}`}>Placement round</h2>
          <p className={`font-semibold text-ink-600 ${fit ? 'text-lg' : 'text-xs'}`}>
            Winners go to the <span className="text-emerald-700">Upper bracket</span>, losers to the <span className="text-sky-700">Lower bracket</span>
          </p>
        </div>
        <div className={fit ? 'w-64' : 'w-full sm:w-48'}>
          <div className={`font-bold tabular-nums text-ink-800 ${fit ? 'text-right text-xl' : 'text-xs'}`}>
            {done} of {matches.length} played
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink-100">
            <div
              className="h-full w-full origin-left rounded-full bg-brand-600 transition-transform duration-500 ease-out motion-reduce:transition-none"
              style={{ transform: `scaleX(${matches.length ? done / matches.length : 0})` }}
            />
          </div>
        </div>
      </div>
      <div
        ref={boxRef}
        className={fit ? 'grid min-h-0 flex-1 gap-4' : 'grid grid-cols-1 gap-2.5 text-[15px] sm:grid-cols-2'}
        style={fit ? { fontSize: font, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: 'minmax(0, 1fr)' } : undefined}
      >
        {matches.map((m) => (
          <PlacementCard key={m.key} match={m} live={liveMatches.find((x) => x.id === m.matchId)} />
        ))}
        {tree.placementBye && (
          <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl bg-emerald-50 ring-1 ring-emerald-200">
            <div className="px-[0.8em] pt-[0.5em] text-[0.62em] font-bold uppercase tracking-wide text-emerald-700">Bye</div>
            <div className="flex flex-1 items-center justify-between gap-[0.6em] px-[0.8em] py-[0.4em]">
              <span className="line-clamp-2 min-w-0 break-words font-bold leading-tight text-ink-900">{tvName(tree.placementBye, 32)}</span>
              <GoesTo upper />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function GoesTo({ upper }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-[0.2em] rounded-full px-[0.6em] py-[0.15em] text-[0.62em] font-bold ${
        upper ? 'bg-emerald-100 text-emerald-800' : 'bg-sky-100 text-sky-800'
      }`}
    >
      {upper ? <ArrowUp size="1em" strokeWidth={3} /> : <ArrowDown size="1em" strokeWidth={3} />} {upper ? 'Upper' : 'Lower'}
    </span>
  );
}

function PlacementCard({ match, live }) {
  const isLive = match.status === 'in_progress';
  const done = match.winnerSide != null;
  const court = live?.court ?? match.court;
  const tag = resultTag(match.resultType);
  const liveScore = live?.umpire_stage && typeof live.live_score?.a === 'number' && typeof live.live_score?.b === 'number' ? live.live_score : null;
  const side = (key, team, score) => {
    const won = done && match.winnerSide === key;
    return (
      <div className={`flex min-h-0 flex-1 items-center justify-between gap-[0.6em] px-[0.8em] py-[0.3em] ${won ? 'bg-emerald-50' : ''}`}>
        <span
          className={`line-clamp-2 min-w-0 break-words leading-tight ${
            won ? 'font-extrabold text-ink-900' : done ? 'font-semibold text-ink-500' : 'font-bold text-ink-900'
          }`}
        >
          {tvName(team?.label, 32) || 'To be decided'}
        </span>
        <span className="flex shrink-0 items-center gap-[0.5em]">
          {done && <GoesTo upper={won} />}
          {score != null && (
            <span className={`text-[1.15em] font-extrabold tabular-nums ${won || isLive ? 'text-emerald-700' : 'text-ink-500'}`}>{score}</span>
          )}
        </span>
      </div>
    );
  };
  return (
    <div
      className={`flex min-h-0 flex-col overflow-hidden rounded-2xl bg-white shadow-sm ${isLive ? 'ring-2 ring-emerald-400' : 'ring-1 ring-ink-200'}`}
    >
      <div
        className={`flex shrink-0 items-center justify-between gap-2 px-[0.8em] py-[0.35em] text-[0.62em] font-bold uppercase tracking-wide ${
          isLive ? 'bg-emerald-600 text-white' : 'bg-ink-50 text-ink-500'
        }`}
      >
        <span>{match.matchCode}</span>
        <span>{isLive ? `Playing now${court ? ` · Court ${court}` : ''}` : tag || (done ? 'Final' : court ? `Court ${court}` : 'Coming up')}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col divide-y divide-ink-100">
        {side('a', match.teamA, liveScore ? liveScore.a : match.scoreA)}
        {side('b', match.teamB, liveScore ? liveScore.b : match.scoreB)}
      </div>
    </div>
  );
}

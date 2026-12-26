import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, FastForward, Loader2, PartyPopper, Radio, Shuffle, Sparkles, Trophy, Users, Zap } from 'lucide-react';
import Modal from '../ui/Modal';
import { drawPlacement, placementMatches, teamNameOf } from '../../utils/placementDraw';
import { drawTimings } from '../../utils/randomizer';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// First names in the pool, so a phone fits every pair without scrolling.
const firstName = (name) => (name || '').trim().split(/\s+/)[0];
const poolName = (e) => (e.player2_name ? `${firstName(e.player_name)} & ${firstName(e.player2_name)}` : e.player_name);
const reducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// The live draw of the placement round for a Double Elimination that splits
// after Round 1. There is nothing to set: it's always one bracket. The pool
// shuffles, a spotlight lands on a team and then on its opponent, and each
// placement match is announced as it forms (Skip jumps to the result). The
// matches shown come from the same planner that creates them, so Confirm
// saves exactly what was announced.
export default function PlacementDrawModal({ category, entries, again = false, allowSameClub, onConfirm, onClose }) {
  const draw = () => drawPlacement(entries, { allowSameClub });
  const [order, setOrder] = useState(draw);
  const { matches, bye } = useMemo(() => placementMatches(order), [order]);
  // intro -> shuffling -> drawing -> complete -> review. The result is decided
  // up front; the show only reveals it. Reduced motion goes to the result.
  const [phase, setPhase] = useState(() => (reducedMotion() ? 'review' : 'intro'));
  const [pool, setPool] = useState(entries);
  const [shown, setShown] = useState([]); // [{ a, b }] as they're called, b null until picked
  const [byeShown, setByeShown] = useState(false);
  const [spotlightId, setSpotlightId] = useState(null);
  const [callout, setCallout] = useState(null); // { key, a, b, index } or { key, bye }
  const [jitterTick, setJitterTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const runRef = useRef(0);
  const listRef = useRef(null);
  const live = phase === 'shuffling' || phase === 'drawing' || phase === 'complete';

  useEffect(() => () => {
    runRef.current += 1; // stops a draw still running when the window closes
  }, []);

  useEffect(() => {
    if (phase !== 'shuffling' && phase !== 'drawing') return undefined;
    const id = setInterval(() => setJitterTick((t) => t + 1), 140);
    return () => clearInterval(id);
  }, [phase]);

  // Keep the newest match in view as the list grows.
  useEffect(() => {
    const box = listRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [shown, byeShown]);

  const { chaseMs, landingMs, perPickMs } = drawTimings(entries.length);
  const estimatedSeconds = Math.max(3, Math.round((1300 + perPickMs * entries.length + 1100) / 1000));

  const runLiveDraw = async (nextOrder) => {
    const run = ++runRef.current;
    const alive = () => runRef.current === run;
    const next = placementMatches(nextOrder);
    setOrder(nextOrder);
    setShown([]);
    setByeShown(false);
    setCallout(null);
    setSpotlightId(null);
    setPool(entries);
    setPhase('shuffling');
    await wait(1300);
    if (!alive()) return;

    setPhase('drawing');
    let remaining = [...entries];
    const chaseSteps = Math.max(4, Math.floor(chaseMs / 90));
    const pick = async (target) => {
      for (let step = 0; step < chaseSteps; step++) {
        if (!alive()) return false;
        const last = step === chaseSteps - 1;
        setSpotlightId(last ? target.id : remaining[Math.floor(Math.random() * remaining.length)]?.id);
        await wait(90);
      }
      if (!alive()) return false;
      remaining = remaining.filter((e) => e.id !== target.id);
      setPool(remaining);
      return true;
    };
    for (let i = 0; i < next.matches.length; i++) {
      const { a, b } = next.matches[i];
      if (!(await pick(a))) return;
      setShown((prev) => [...prev, { a, b: null }]);
      setCallout({ key: `${i}-a`, a, b: null, index: i });
      await wait(Math.round(landingMs * 0.6));
      if (!(await pick(b))) return;
      setShown((prev) => prev.map((m, idx) => (idx === i ? { a, b } : m)));
      setCallout({ key: `${i}-b`, a, b, index: i });
      await wait(landingMs);
    }
    if (next.bye) {
      if (!(await pick(next.bye))) return;
      setByeShown(true);
      setCallout({ key: 'bye', bye: next.bye });
      await wait(landingMs + 400);
    }
    if (!alive()) return;
    setSpotlightId(null);
    setPhase('complete');
    await wait(1100);
    if (!alive()) return;
    setPhase('review');
  };

  const skip = () => {
    runRef.current += 1;
    setSpotlightId(null);
    setPhase('review');
  };

  const drawAgain = () => {
    const next = draw();
    if (reducedMotion()) setOrder(next);
    else runLiveDraw(next);
  };

  const confirmDraw = async () => {
    setSaving(true);
    try {
      await onConfirm(order);
    } finally {
      setSaving(false);
    }
  };

  const summary = `${entries.length} teams → ${matches.length} placement ${matches.length === 1 ? 'match' : 'matches'}${bye ? ' + 1 bye' : ''}`;

  return (
    <Modal
      open
      onClose={saving ? () => {} : live ? skip : onClose}
      title={`Draw the placement round — ${category.name}`}
      icon={Shuffle}
      maxWidth="max-w-3xl"
    >
      {phase === 'intro' && (
        <div className="flex flex-col gap-5">
          <div className="flex items-start gap-2.5 rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-800">
            <Users size={16} className="mt-0.5 shrink-0" />
            <span>
              <strong>{summary}.</strong> Winners go to the Upper bracket, losers to the Lower bracket.
            </span>
          </div>
          <ul className="flex flex-col gap-1.5 text-sm text-ink-600">
            <li>• The draw decides who plays whom. It’s fully random.</li>
            {!allowSameClub && <li>• Clubmates don’t meet in this round where possible.</li>}
            {bye && <li>• With an odd number of teams, one team gets a bye straight to the Upper bracket.</li>}
            {again && <li className="font-semibold text-amber-700">• The current placement matches are replaced when you confirm.</li>}
          </ul>
          <button
            type="button"
            onClick={() => runLiveDraw(order)}
            className="press-scale flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-brand-600 to-brand-700 py-3.5 text-sm font-bold text-white shadow-lg shadow-brand-600/30 hover:from-brand-700 hover:to-brand-800"
          >
            <Zap size={17} /> Start the live draw
          </button>
          <div className="-mt-2 flex flex-col items-center gap-1 text-center">
            <p className="text-[11px] text-ink-500">Teams are called out one at a time and each match is announced, about {estimatedSeconds} seconds.</p>
            <button type="button" onClick={() => setPhase('review')} className="rounded-full px-3 py-1.5 text-xs font-bold text-ink-500 hover:bg-ink-50 hover:text-ink-700">
              Skip the show, see the matches now
            </button>
          </div>
        </div>
      )}

      {live && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-ink-900 px-4 py-3 text-white">
            <span className="flex min-w-0 items-center gap-2">
              <Radio size={14} className="shrink-0 animate-pulse-soft text-rose-400" />
              <span className="font-display text-xs font-bold uppercase tracking-widest">
                {phase === 'shuffling' && 'Shuffling the teams…'}
                {phase === 'drawing' && (byeShown ? 'Live draw · the bye' : `Live draw · match ${Math.min(shown.length || 1, matches.length)} of ${matches.length}`)}
                {phase === 'complete' && 'Draw complete!'}
              </span>
              {phase === 'complete' && <PartyPopper size={14} className="shrink-0 text-amber-300" />}
            </span>
            {phase !== 'complete' && (
              <button
                type="button"
                onClick={skip}
                className="press-scale inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-white/20"
              >
                <FastForward size={12} /> Skip
              </button>
            )}
          </div>

          <div className="flex min-h-[64px] flex-col justify-center" aria-live="polite">
            {callout && (
              <div
                key={callout.key}
                className={`animate-modal-in flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-center text-sm font-bold ${
                  callout.bye ? 'bg-emerald-50 text-emerald-900' : callout.b ? 'bg-amber-50 text-amber-900' : 'bg-brand-50 text-brand-900'
                }`}
              >
                <Sparkles size={16} className={`shrink-0 ${callout.bye ? 'text-emerald-500' : callout.b ? 'text-amber-500' : 'text-brand-500'}`} />
                <span>
                  {callout.bye ? (
                    <>{teamNameOf(callout.bye)}: bye, straight to the Upper bracket!</>
                  ) : callout.b ? (
                    <>
                      Match {callout.index + 1}: {teamNameOf(callout.a)} <span className="font-normal text-amber-700">vs</span> {teamNameOf(callout.b)}!
                    </>
                  ) : (
                    <>
                      {teamNameOf(callout.a)}… <span className="font-normal text-brand-700">who will they play?</span>
                    </>
                  )}
                </span>
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-500">
              {pool.length > 0 ? `${pool.length} still to be drawn` : 'Everyone is drawn'}
            </div>
            <div
              // Keeps its starting height as the pool empties, so the window doesn't shift.
              ref={(el) => {
                if (el && !el.style.minHeight) el.style.minHeight = `${el.offsetHeight}px`;
              }}
              className="flex min-h-[64px] flex-wrap content-start gap-1.5 rounded-2xl border border-dashed border-ink-200 bg-ink-50/50 p-3"
            >
              {pool.map((e, i) => {
                const spot = e.id === spotlightId;
                const jx = ((((i * 37 + jitterTick * 17) % 11) - 5) * 0.5).toFixed(1);
                const jy = ((((i * 53 + jitterTick * 11) % 9) - 4) * 0.5).toFixed(1);
                return (
                  <span
                    key={e.id}
                    style={!spot ? { transform: `translate(${jx}px, ${jy}px)` } : undefined}
                    className={`inline-flex max-w-full items-center rounded-full px-2.5 py-1 text-xs sm:px-3 sm:py-1.5 font-semibold transition-transform duration-100 ${
                      spot ? 'scale-105 bg-brand-600 text-white shadow-lg shadow-brand-600/40' : 'bg-white text-ink-600 shadow-sm'
                    }`}
                  >
                    <span className="truncate">{poolName(e)}</span>
                  </span>
                );
              })}
            </div>
          </div>

          <div ref={listRef} className="grid h-[24vh] content-start grid-cols-1 gap-2 overflow-y-auto pr-1 sm:h-[32vh] sm:grid-cols-2">
            {shown.map((m, i) => (
              <MatchCard key={m.a.id} index={i} a={m.a} b={m.b} animate />
            ))}
            {byeShown && bye && <ByeCard team={bye} animate />}
          </div>
        </div>
      )}

      {phase === 'review' && (
        <div className="flex flex-col gap-4">
          <p className="text-xs text-ink-600">
            <span className="font-bold text-ink-900">{summary}.</span> Winners go to the Upper bracket, losers to the Lower bracket.
          </p>
          <div className="grid max-h-[46vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:max-h-[54vh] sm:grid-cols-2">
            {matches.map((m, i) => (
              <MatchCard key={m.a.id} index={i} a={m.a} b={m.b} />
            ))}
            {bye && <ByeCard team={bye} />}
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-ink-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={drawAgain}
              disabled={saving}
              className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50"
            >
              <Shuffle size={14} /> Draw again
            </button>
            <button
              type="button"
              onClick={confirmDraw}
              disabled={saving}
              className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} {saving ? 'Creating matches…' : 'Confirm & create matches'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function MatchCard({ index, a, b, animate }) {
  return (
    <div className={`rounded-2xl bg-ink-50 p-2.5 ${animate ? 'animate-modal-in' : ''}`}>
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1 text-[10px] font-bold uppercase tracking-wide text-ink-500">
        <span>Match {index + 1}</span>
        <span className="normal-case tracking-normal">
          <span className="text-emerald-700">Winner → Upper</span> · <span className="text-sky-700">Loser → Lower</span>
        </span>
      </div>
      <div className="rounded-xl bg-white px-3 py-2 text-sm font-semibold leading-snug text-ink-900 ring-1 ring-ink-100">
        <div className="break-words">{teamNameOf(a)}</div>
        <div className="my-1 flex items-center gap-2 text-[10px] font-bold uppercase text-ink-400">
          <span className="h-px flex-1 bg-ink-100" /> vs <span className="h-px flex-1 bg-ink-100" />
        </div>
        {b ? <div className="break-words">{teamNameOf(b)}</div> : <div className="text-center text-ink-400">?</div>}
      </div>
    </div>
  );
}

function ByeCard({ team, animate }) {
  return (
    <div className={`rounded-2xl bg-emerald-50 p-2.5 ring-1 ring-emerald-200 ${animate ? 'animate-modal-in' : ''}`}>
      <div className="mb-1.5 flex items-center gap-1 px-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
        <Trophy size={11} /> Bye
      </div>
      <div className="rounded-xl bg-white px-3 py-2 text-sm font-semibold text-ink-900 ring-1 ring-emerald-100">
        <div className="break-words">{teamNameOf(team)}</div>
        <div className="mt-0.5 text-xs font-semibold text-emerald-700">Straight to the Upper bracket</div>
      </div>
    </div>
  );
}

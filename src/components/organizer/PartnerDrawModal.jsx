import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, FastForward, Loader2, PartyPopper, Radio, Save, Shuffle, Sparkles, Users, Wand2, Zap } from 'lucide-react';
import Modal from '../ui/Modal';
import { useConfirm } from '../../context/ConfirmContext';
import { bestFixSwap, drawPartners, formatRating, pairRating, swapPlayers } from '../../utils/partnerDraw';
import { blockedOf, comboLabel, levelsOf, pairBreaks, playerLevel, rulesSummary, toneFor } from '../../utils/partnerLevels';
import { drawTimings } from '../../utils/randomizer';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// The organizer's partner draw for a random partner category. Starts with a
// live draw like the bracket randomizer: the pool shuffles, a spotlight
// races across the players and lands on each pick, and every pair is
// announced as it forms (Skip jumps to the result). Then the organizer can
// swap two players (tap one, then the other) and save either quietly or
// with the live reveal on the TV and the public event page. With skill
// levels, each player shows their level and a pair that breaks a "can't be
// partners" rule is flagged with a one-tap Fix.
export default function PartnerDrawModal({ category, players, allowSameClub, onSave, onClose }) {
  const confirm = useConfirm();
  const balance = Boolean(category.partner_balance);
  const levels = useMemo(() => levelsOf(category), [category]);
  const blocked = useMemo(() => blockedOf(category, levels), [category, levels]);
  const rules = { levels, blocked, avoidSameClub: !allowSameClub };
  const draw = () => drawPartners(players, { balance, avoidSameClub: !allowSameClub, levels, blocked });
  const [pairs, setPairs] = useState(draw);
  const [selected, setSelected] = useState(null);
  const [saving, setSaving] = useState(null); // 'quiet' | 'reveal'

  // Live draw: intro → shuffling → drawing → complete → review. The pairs
  // are decided up front (drawPartners); the show only reveals them.
  // Reduced motion skips straight to the pairs.
  const [phase, setPhase] = useState(() => (reducedMotion() ? 'review' : 'intro'));
  const [pool, setPool] = useState(players);
  const [shown, setShown] = useState([]); // [{ a, b }] as they're called, b null until picked
  const [spotlightId, setSpotlightId] = useState(null);
  const [callout, setCallout] = useState(null); // { a, b, index }
  const [jitterTick, setJitterTick] = useState(0);
  const runRef = useRef(0);
  const pairsBoxRef = useRef(null);
  const live = phase === 'shuffling' || phase === 'drawing' || phase === 'complete';

  useEffect(() => () => {
    runRef.current += 1; // stops a draw still running when the window closes
  }, []);

  // The shuffling pile wobbles while the draw runs.
  useEffect(() => {
    if (phase !== 'shuffling' && phase !== 'drawing') return undefined;
    const id = setInterval(() => setJitterTick((t) => t + 1), 140);
    return () => clearInterval(id);
  }, [phase]);

  // Keep the newest pair in view as the list grows.
  useEffect(() => {
    const box = pairsBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [shown]);

  const brokenCount = pairs.filter((p) => pairBreaks(p, levels, blocked)).length;
  const { chaseMs, landingMs, perPickMs } = drawTimings(players.length);
  const estimatedSeconds = Math.max(3, Math.round((1300 + perPickMs * players.length + 1100) / 1000));

  const runLiveDraw = async (nextPairs) => {
    const run = ++runRef.current;
    const alive = () => runRef.current === run;
    setPairs(nextPairs);
    setSelected(null);
    setShown([]);
    setCallout(null);
    setSpotlightId(null);
    setPool(players);
    setPhase('shuffling');
    await wait(1300);
    if (!alive()) return;

    setPhase('drawing');
    let remaining = [...players];
    const chaseSteps = Math.max(4, Math.floor(chaseMs / 90));
    for (let i = 0; i < nextPairs.length; i++) {
      for (const side of ['a', 'b']) {
        const target = nextPairs[i][side];
        // Chase: spotlight random players still in the pool, then land.
        for (let step = 0; step < chaseSteps; step++) {
          if (!alive()) return;
          const last = step === chaseSteps - 1;
          setSpotlightId(last ? target.id : remaining[Math.floor(Math.random() * remaining.length)]?.id);
          await wait(90);
        }
        if (!alive()) return;
        remaining = remaining.filter((p) => p.id !== target.id);
        setPool(remaining);
        if (side === 'a') {
          setShown((prev) => [...prev, { a: target, b: null }]);
          setCallout({ a: target, b: null, index: i });
          await wait(Math.round(landingMs * 0.6));
        } else {
          setShown((prev) => prev.map((p, idx) => (idx === i ? { ...p, b: target } : p)));
          setCallout({ a: nextPairs[i].a, b: target, index: i });
          await wait(landingMs);
        }
      }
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

  const reshuffle = () => {
    const next = draw();
    if (reducedMotion()) {
      setPairs(next);
      setSelected(null);
      return;
    }
    runLiveDraw(next);
  };

  const tap = (id) => {
    if (selected == null) return setSelected(id);
    if (selected === id) return setSelected(null);
    setPairs((prev) => swapPlayers(prev, selected, id));
    setSelected(null);
  };

  const spread = useMemo(() => {
    const avgs = pairs.map(pairRating).filter((r) => r != null);
    return avgs.length > 1 ? Math.max(...avgs) - Math.min(...avgs) : null;
  }, [pairs]);

  const breaking = pairs.filter((p) => pairBreaks(p, levels, blocked)).length;

  const fix = (i) => {
    const next = bestFixSwap(pairs, i, rules);
    if (next) {
      setPairs(next);
      setSelected(null);
    }
  };

  const save = async (reveal) => {
    if (breaking > 0) {
      const ok = await confirm({
        title: `${breaking} ${breaking === 1 ? 'pair breaks' : 'pairs break'} your rules`,
        message: 'You can still save. Players and screens only see the pairs, not the rules.',
        confirmLabel: 'Save anyway',
        danger: false,
      });
      if (!ok) return;
    }
    setSaving(reveal ? 'reveal' : 'quiet');
    try {
      await onSave(pairs, reveal);
    } finally {
      setSaving(null);
    }
  };

  const chip = (p) => {
    const on = selected === p.id;
    return (
      <button
        key={p.id}
        type="button"
        onClick={() => tap(p.id)}
        aria-pressed={on}
        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-sm font-semibold transition-[background-color,box-shadow,transform] duration-150 active:scale-[0.98] ${
          on ? 'bg-brand-600 text-white shadow-sm' : selected ? 'bg-white text-ink-800 ring-1 ring-brand-300 hover:bg-brand-50' : 'bg-white text-ink-800 ring-1 ring-ink-100 hover:bg-ink-50'
        }`}
      >
        <span className="min-w-0 leading-tight">
          <span className="block break-words">{p.player_name}</span>
          {levels.length > 0 && <LevelTag levels={levels} name={playerLevel(p, levels)} inverted={on} />}
        </span>
        {p.player_rating != null && (
          <span className={`shrink-0 text-[11px] font-bold tabular-nums ${on ? 'text-white/80' : 'text-ink-400'}`}>{formatRating(p.player_rating)}</span>
        )}
      </button>
    );
  };

  return (
    <Modal open onClose={saving ? () => {} : live ? skip : onClose} title={`Draw partners — ${category.name}`} icon={Shuffle} maxWidth="max-w-3xl">
      {phase === 'intro' && (
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-2.5 rounded-xl bg-brand-50 px-4 py-3 text-sm text-brand-800">
            <Users size={16} className="shrink-0" />
            <span>
              <strong>{players.length}</strong> players ready → <strong>{pairs.length}</strong> pairs.
            </span>
          </div>
          <ul className="flex flex-col gap-1.5 text-sm text-ink-600">
            <li>• {balance ? 'Balanced by rating: a stronger player with a weaker one.' : 'Fully random pairs.'}</li>
            {!allowSameClub && <li>• Clubmates are kept apart where possible.</li>}
            {levels.length > 0 && blocked.length > 0 && <li>• {rulesSummary(blocked, levels)}</li>}
            {brokenCount > 0 && (
              <li className="font-semibold text-amber-700">
                • {brokenCount === 1 ? '1 pair can’t keep this rule' : `${brokenCount} pairs can’t keep this rule`} with these players. It’s marked after the draw.
              </li>
            )}
          </ul>
          <button
            type="button"
            onClick={() => runLiveDraw(pairs)}
            className="press-scale flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-brand-600 to-brand-700 py-3.5 text-sm font-bold text-white shadow-lg shadow-brand-600/30 hover:from-brand-700 hover:to-brand-800"
          >
            <Zap size={17} /> Start the live draw
          </button>
          <div className="-mt-2 flex flex-col items-center gap-1 text-center">
            <p className="text-[11px] text-ink-400">Players are called out one at a time and each pair is announced, about {estimatedSeconds}s.</p>
            <button type="button" onClick={() => setPhase('review')} className="rounded-full px-3 py-1.5 text-xs font-bold text-ink-500 hover:bg-ink-50 hover:text-ink-700">
              Skip the show, see the pairs now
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
                {phase === 'shuffling' && 'Shuffling the players…'}
                {phase === 'drawing' && `Live draw · pair ${Math.min(shown.length || 1, pairs.length)} of ${pairs.length}`}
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

          <div className="min-h-[56px]" aria-live="polite">
            {callout && (
              <div
                key={`${callout.index}-${callout.b ? 'b' : 'a'}`}
                className={`animate-modal-in flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-center ${callout.b ? 'bg-amber-50' : 'bg-brand-50'}`}
              >
                <Sparkles size={16} className={`shrink-0 ${callout.b ? 'text-amber-500' : 'text-brand-500'}`} />
                <span className={`text-sm font-bold ${callout.b ? 'text-amber-900' : 'text-brand-900'}`}>
                  {callout.b ? (
                    <>
                      Pair {callout.index + 1}: {callout.a.player_name} <span className="font-normal text-amber-700">&amp;</span> {callout.b.player_name}!
                    </>
                  ) : (
                    <>
                      {callout.a.player_name} <span className="font-normal text-brand-700">is up. Who's the partner?</span>
                    </>
                  )}
                </span>
              </div>
            )}
          </div>

          <div>
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-400">
              {pool.length > 0 ? `${pool.length} still in the pool` : 'Pool empty'}
            </div>
            <div
              // Keeps its starting height as the pool empties, so the window doesn't shift.
              ref={(el) => {
                if (el && !el.style.minHeight) el.style.minHeight = `${el.offsetHeight}px`;
              }}
              className="flex min-h-[64px] flex-wrap content-start gap-1.5 rounded-2xl border border-dashed border-ink-200 bg-ink-50/50 p-3"
            >
              {pool.map((p, i) => {
                const spot = p.id === spotlightId;
                const jx = ((((i * 37 + jitterTick * 17) % 11) - 5) * 0.6).toFixed(1);
                const jy = ((((i * 53 + jitterTick * 11) % 9) - 4) * 0.6).toFixed(1);
                const jr = (((i * 29 + jitterTick * 7) % 7) - 3).toFixed(1);
                return (
                  <span
                    key={p.id}
                    style={!spot ? { transform: `translate(${jx}px, ${jy}px) rotate(${jr}deg)` } : undefined}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-transform duration-100 ${
                      spot ? 'scale-110 bg-brand-600 text-white shadow-lg shadow-brand-600/40' : 'bg-white text-ink-600 shadow-sm'
                    }`}
                  >
                    {levels.length > 0 && <span className={`h-1.5 w-1.5 rounded-full ${spot ? 'bg-white' : toneFor(levels, playerLevel(p, levels)).dot}`} aria-hidden="true" />}
                    {p.player_name}
                  </span>
                );
              })}
              {pool.length === 0 && <span className="text-xs text-ink-400">Everyone has a partner.</span>}
            </div>
          </div>

          <div ref={pairsBoxRef} className="grid h-[34vh] content-start grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {shown.map((pair, i) => (
              <div key={pair.a.id} className="animate-modal-in rounded-2xl bg-ink-50 p-2">
                <div className="mb-1 px-1 text-[10px] font-bold uppercase tracking-wide text-ink-400">Pair {i + 1}</div>
                <div className="flex gap-1.5">
                  <LivePlayer player={pair.a} levels={levels} />
                  {pair.b ? (
                    <LivePlayer player={pair.b} levels={levels} />
                  ) : (
                    <span className="flex min-w-0 flex-1 items-center justify-center rounded-xl border border-dashed border-ink-300 px-2.5 py-2 text-sm font-bold text-ink-400">
                      ?
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {phase === 'review' && (
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
          <span>
            {players.length} players → <span className="font-bold text-ink-800">{pairs.length} pairs</span> ·{' '}
            {balance ? 'balanced by rating (strong with weaker)' : 'fully random'}
            {!allowSameClub ? ' · clubmates kept apart where possible' : ''}
          </span>
          {spread != null && <span className="font-semibold">Pair averages within {formatRating(spread) || '0'}</span>}
        </div>

        {levels.length > 0 && blocked.length > 0 && (
          <p
            className={`flex items-start gap-1.5 rounded-xl px-3 py-2 text-xs ${
              breaking ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-200' : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
            }`}
          >
            {breaking ? <AlertTriangle size={13} className="mt-0.5 shrink-0" /> : <Sparkles size={13} className="mt-0.5 shrink-0" />}
            <span>
              <span className="font-bold">{breaking ? `${breaking} ${breaking === 1 ? 'pair breaks' : 'pairs break'} your rules.` : 'All pairs follow your rules.'}</span>{' '}
              {rulesSummary(blocked, levels)}
            </span>
          </p>
        )}

        <p className="flex items-center gap-1.5 rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600">
          <ArrowLeftRight size={13} className="shrink-0 text-brand-600" />
          {selected ? 'Now tap the player to swap with.' : 'To swap two players, tap one, then the other.'}
        </p>

        <div className="grid max-h-[52vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
          {pairs.map((pair, i) => {
            const breaks = pairBreaks(pair, levels, blocked);
            const canFix = breaks && bestFixSwap(pairs, i, rules) != null;
            return (
              <div
                key={`${pair.a.id}-${pair.b.id}`}
                className={`rounded-2xl p-2 ${breaks ? 'bg-amber-50 ring-1 ring-amber-300' : 'bg-ink-50'}`}
              >
                <div className="mb-1 flex items-center justify-between px-1 text-[10px] font-bold uppercase tracking-wide text-ink-400">
                  <span>Pair {i + 1}</span>
                  {pairRating(pair) != null && <span className="tabular-nums">avg {formatRating(pairRating(pair))}</span>}
                </div>
                <div className="flex gap-1.5">
                  {chip(pair.a)}
                  {chip(pair.b)}
                </div>
                {breaks && (
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 px-1">
                    <span className="flex items-center gap-1 text-[11px] font-bold text-amber-800">
                      <AlertTriangle size={12} /> Breaks rule: {comboLabel([playerLevel(pair.a, levels), playerLevel(pair.b, levels)])}
                    </span>
                    {canFix ? (
                      <button
                        type="button"
                        onClick={() => fix(i)}
                        className="press-scale inline-flex min-h-8 items-center gap-1 rounded-full bg-white px-3 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"
                      >
                        <Wand2 size={12} /> Fix
                      </button>
                    ) : (
                      <span className="text-[11px] text-amber-800">No clean swap. Move a player or keep it.</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-ink-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            onClick={reshuffle}
            disabled={Boolean(saving)}
            className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50"
          >
            <Shuffle size={14} /> Draw again
          </button>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => save(false)}
              disabled={Boolean(saving)}
              title="Save the pairs without showing them on the TV or the event page yet"
              className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50"
            >
              {saving === 'quiet' ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save quietly
            </button>
            <button
              type="button"
              onClick={() => save(true)}
              disabled={Boolean(saving)}
              title="Save and play the pair-by-pair reveal on the TV Preview Screen and the public event page"
              className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
            >
              {saving === 'reveal' ? <Loader2 size={14} className="animate-spin" /> : <Radio size={14} />} Save &amp; reveal on screens
            </button>
          </div>
        </div>
        <p className="-mt-2 flex items-center gap-1 text-[11px] text-ink-400">
          <Sparkles size={11} /> Pairs can be redrawn until brackets are drawn.
        </p>
      </div>
      )}
    </Modal>
  );
}

function LevelTag({ levels, name, inverted = false }) {
  const tone = toneFor(levels, name);
  return (
    <span className={`mt-0.5 inline-flex items-center gap-1 text-[10px] font-bold ${inverted ? 'text-white/85' : 'text-ink-500'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
      {name || 'No level'}
    </span>
  );
}

// A player in the live draw's pair list: name, level and rating, no tapping.
function LivePlayer({ player, levels }) {
  return (
    <span className="animate-modal-in flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-2 text-sm font-semibold text-ink-800 ring-1 ring-ink-100">
      <span className="min-w-0 leading-tight">
        <span className="block break-words">{player.player_name}</span>
        {levels.length > 0 && <LevelTag levels={levels} name={playerLevel(player, levels)} />}
      </span>
      {player.player_rating != null && <span className="shrink-0 text-[11px] font-bold tabular-nums text-ink-400">{formatRating(player.player_rating)}</span>}
    </span>
  );
}

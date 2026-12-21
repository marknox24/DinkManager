import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, Loader2, Radio, Save, Shuffle, Sparkles, Wand2 } from 'lucide-react';
import Modal from '../ui/Modal';
import { useConfirm } from '../../context/ConfirmContext';
import { bestFixSwap, drawPartners, formatRating, pairRating, swapPlayers } from '../../utils/partnerDraw';
import { blockedOf, comboLabel, levelsOf, pairBreaks, playerLevel, rulesSummary, toneFor } from '../../utils/partnerLevels';

// The organizer's partner draw for a random partner category. Shuffles,
// shows the pairs, lets the organizer swap two players (tap one, then the
// other), and saves either quietly or with the live reveal on the TV and the
// public event page. With skill levels, each player shows their level and
// a pair that breaks a "can't be partners" rule is flagged with a one-tap Fix.
export default function PartnerDrawModal({ category, players, allowSameClub, onSave, onClose }) {
  const confirm = useConfirm();
  const balance = Boolean(category.partner_balance);
  const levels = useMemo(() => levelsOf(category), [category]);
  const blocked = useMemo(() => blockedOf(category, levels), [category, levels]);
  const rules = { levels, blocked, avoidSameClub: !allowSameClub };
  const draw = () => drawPartners(players, { balance, avoidSameClub: !allowSameClub, levels, blocked });
  const [pairs, setPairs] = useState(draw);
  const [selected, setSelected] = useState(null);
  const [shuffling, setShuffling] = useState(true);
  const [saving, setSaving] = useState(null); // 'quiet' | 'reveal'

  // A short shuffle beat before the pairs settle — the draw itself is
  // instant; this only makes "something random happened" readable.
  useEffect(() => {
    if (!shuffling) return undefined;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const id = setTimeout(() => setShuffling(false), reduce ? 0 : 650);
    return () => clearTimeout(id);
  }, [shuffling]);

  const reshuffle = () => {
    setPairs(draw());
    setSelected(null);
    setShuffling(true);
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
    <Modal open onClose={saving ? () => {} : onClose} title={`Draw partners — ${category.name}`} icon={Shuffle} maxWidth="max-w-3xl">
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

        <div className={`grid max-h-[52vh] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 ${shuffling ? 'pointer-events-none' : ''}`}>
          {pairs.map((pair, i) => {
            const breaks = pairBreaks(pair, levels, blocked);
            const canFix = breaks && bestFixSwap(pairs, i, rules) != null;
            return (
              <div
                key={`${pair.a.id}-${pair.b.id}`}
                className={`rounded-2xl p-2 transition-[opacity,transform] duration-300 ease-out motion-reduce:transition-none ${
                  breaks ? 'bg-amber-50 ring-1 ring-amber-300' : 'bg-ink-50'
                } ${shuffling ? 'translate-y-1 opacity-0' : 'translate-y-0 opacity-100'}`}
                style={{ transitionDelay: shuffling ? '0ms' : `${Math.min(i, 12) * 30}ms` }}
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
            <Shuffle size={14} /> Shuffle again
          </button>
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => save(false)}
              disabled={Boolean(saving) || shuffling}
              title="Save the pairs without showing them on the TV or the event page yet"
              className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50"
            >
              {saving === 'quiet' ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save quietly
            </button>
            <button
              type="button"
              onClick={() => save(true)}
              disabled={Boolean(saving) || shuffling}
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

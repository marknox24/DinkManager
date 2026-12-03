import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Coins, RotateCcw, Trophy } from 'lucide-react';
import Modal from '../ui/Modal';
import { useToast } from '../../context/ToastContext';
import { getPplCandidates } from '../../data/playoffApi';
import { PPL_LABEL, pplFirstStage, pplSlotLabel, thirdPlaceKey } from '../../utils/pplPreset';
import { teamLabel } from '../../utils/match';

const ordinalPlace = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : '3rd');
const signed = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n)}`;

// Opens before a "PPL 3 brackets RR" category's first knockout stage. Lists
// the teams being ranked across groups — the six qualifiers (3 groups) or the
// six 3rd-place teams (6 groups) — by wins, point differential and points
// scored, and previews the fixtures that order produces. The organizer can
// move any team up or down: it's their manual override for the day. A tie
// that changes who plays whom must be settled (coin toss) and confirmed
// before Generate turns on. `onConfirm` resolves false when generating was
// refused, so the popup stays open and reloads the standings.
export default function PplSeedingModal({ level, category, onConfirm, onClose }) {
  const { pushToast } = useToast();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [order, setOrder] = useState(null); // team ids, best first
  const [tieSettled, setTieSettled] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (data || loadError) return undefined;
    let cancelled = false;
    getPplCandidates(category.id)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setOrder(result.ranked.map((r) => r.team.id));
      })
      .catch((e) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [data, loadError, category.id]);

  const poolCount = data?.poolCount ?? category.playoff_pool_count;
  const byId = useMemo(() => new Map((data?.ranked || []).map((r) => [r.team.id, r])), [data]);
  const standingsOrder = useMemo(() => (data ? data.ranked.map((r) => r.team.id) : []), [data]);
  const changedByHand = Boolean(order) && order.some((id, i) => id !== standingsOrder[i]);

  // The fixtures this order produces, worked out by the same code that
  // generates them.
  const preview = useMemo(() => {
    if (!data || !order) return null;
    try {
      const stage = pplFirstStage(poolCount, data.rankedByLetter, order);
      const names = new Map(stage.seedEntries.map((e) => [e.seedLabel, teamLabel(e.source)]));
      return { ...stage, names };
    } catch {
      return null;
    }
  }, [data, order, poolCount]);

  const move = (index, delta) => {
    setOrder((prev) => {
      const next = [...prev];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const generated = await onConfirm({ seedOrder: order });
      if (generated === false) {
        // Usually a score changed meanwhile: start again from fresh standings.
        setData(null);
        setLoadError(null);
        setOrder(null);
        setTieSettled(false);
      }
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const tieOpen = Boolean(data?.tieMatters) && !tieSettled;
  const canConfirm = !submitting && Boolean(preview) && !loadError && !tieOpen;
  const isSix = poolCount === 6;
  // Only ties that change who plays whom are flagged: with 6 groups that's a
  // tie across the cut for the last place (the table places the four by
  // group, not rank).
  const tiedGroups = new Set(
    (data?.ranked || [])
      .filter((r, i, all) => all.some((o, j) => j !== i && o.group === r.group))
      .filter((r) => !isSix || (data.tieMatters && r.group === data.ranked[3].group))
      .map((r) => r.group)
  );

  return (
    <Modal open onClose={onClose} title={`Generate ${level.label}`} icon={Trophy} maxWidth="max-w-2xl">
      <p className="mb-3 text-sm text-ink-600">
        <span className="font-semibold text-ink-900">{PPL_LABEL}</span> · {poolCount} groups.{' '}
        {isSix
          ? 'The six 3rd-place teams are ranked by wins, then point differential, then points scored. The top four go through.'
          : 'The top 2 of each group are ranked by wins, then point differential, then points scored, as Seeds 1–6.'}{' '}
        Use the arrows to change the order if you need to.
      </p>

      {loadError ? (
        <p className="mb-4 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">{loadError}</p>
      ) : !data || !order ? (
        <p className="mb-4 text-sm text-ink-400">Loading the standings…</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            {data.uneven && (
              <div className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>The groups have different numbers of teams, so win totals aren't directly comparable. Check the order before generating.</span>
              </div>
            )}
            {data.tieMatters && (
              <div className="mb-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                <div className="flex items-start gap-2">
                  <Coins size={14} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="font-semibold">Tied teams</span> — level on wins, point differential and points scored
                    {isSix ? ', at the cut for the last place' : ''}. Settle it with a coin toss, then put the winner higher.
                  </span>
                </div>
                <label className="mt-2 flex cursor-pointer items-center gap-2 pl-[22px] font-semibold">
                  <input
                    type="checkbox"
                    checked={tieSettled}
                    onChange={(e) => setTieSettled(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded border-amber-300 accent-brand-600"
                  />
                  Coin toss done. The order below is the result.
                </label>
              </div>
            )}

            <ol className="flex flex-col gap-1.5">
              {order.map((id, i) => {
                const r = byId.get(id);
                const t = r.team;
                const tied = tiedGroups.has(r.group);
                const out = isSix && i >= 4;
                return (
                  <li
                    key={id}
                    className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${
                      tied ? 'border-amber-200 bg-amber-50/50' : out ? 'border-dashed border-ink-200 bg-ink-50/50' : 'border-ink-100 bg-white'
                    }`}
                  >
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
                        out ? 'bg-ink-200 text-ink-500' : 'bg-brand-600 text-white'
                      }`}
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate text-sm font-semibold ${out ? 'text-ink-500' : 'text-ink-900'}`}>{teamLabel(t)}</span>
                      <span className="block text-[11px] text-ink-500">
                        {ordinalPlace(t.group_rank)} Group {t.group_letter} · {t.wins}–{t.losses} · PD {signed(t.points_for - t.points_against)} · PF {t.points_for}
                        {tied && <span className="ml-1.5 font-bold text-amber-700">Tied</span>}
                        {out && <span className="ml-1.5 font-semibold">Out</span>}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col">
                      <button
                        type="button"
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        aria-label={`Move ${teamLabel(t)} up`}
                        className="rounded p-0.5 text-ink-500 transition-colors hover:bg-ink-100 disabled:opacity-25"
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => move(i, 1)}
                        disabled={i === order.length - 1}
                        aria-label={`Move ${teamLabel(t)} down`}
                        className="rounded p-0.5 text-ink-500 transition-colors hover:bg-ink-100 disabled:opacity-25"
                      >
                        <ArrowDown size={14} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
            {changedByHand && (
              <button
                type="button"
                onClick={() => setOrder(standingsOrder)}
                className="mt-2 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink-700"
              >
                <RotateCcw size={12} /> Reset to standings
              </button>
            )}
          </div>

          <div>
            <div className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{level.label}</div>
            {preview && (
              <div className="flex flex-col gap-1.5">
                {preview.fixtures.map(([a, b], i) => (
                  <div key={i} className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600">
                    <span className="font-bold text-ink-800">{isSix ? `R16-${i + 1}` : `QF${i + 1}`}</span> · {pplSlotLabel(a)}{' '}
                    <span className="font-semibold text-ink-800">{preview.names.get(a)}</span> <span className="text-ink-400">vs</span> {pplSlotLabel(b)}{' '}
                    <span className="font-semibold text-ink-800">{preview.names.get(b)}</span>
                  </div>
                ))}
                {isSix ? (
                  <p className="mt-1 text-[11px] text-ink-400">
                    3rd-place teams from groups {preview.advancing.slice().sort().join(', ')} go through (table row {thirdPlaceKey(preview.advancing)}).
                  </p>
                ) : (
                  <>
                    <div className="mt-2 mb-1 text-xs font-bold uppercase tracking-wide text-ink-500">Waiting in the Semifinals</div>
                    <div className="rounded-xl border border-dashed border-ink-200 px-3 py-2 text-xs text-ink-600">
                      <span className="font-bold text-ink-800">SF1</span> · Seed 1 <span className="font-semibold text-ink-800">{preview.names.get('S1')}</span>{' '}
                      <span className="text-ink-400">vs</span> winner of QF2
                    </div>
                    <div className="rounded-xl border border-dashed border-ink-200 px-3 py-2 text-xs text-ink-600">
                      <span className="font-bold text-ink-800">SF2</span> · Seed 2 <span className="font-semibold text-ink-800">{preview.names.get('S2')}</span>{' '}
                      <span className="text-ink-400">vs</span> winner of QF1
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-xl border border-ink-200 px-4 py-2.5 text-sm font-semibold text-ink-600 transition-colors hover:bg-ink-50">
          Cancel
        </button>
        <button
          onClick={handleConfirm}
          disabled={!canConfirm}
          className="press-scale rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-colors hover:bg-brand-700 disabled:opacity-50"
        >
          {submitting ? 'Generating…' : `Generate ${level.label}`}
        </button>
      </div>
    </Modal>
  );
}

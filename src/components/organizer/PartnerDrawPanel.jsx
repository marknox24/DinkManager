import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ListOrdered, Loader2, MoveRight, QrCode, Radio, RotateCcw, Shuffle, UserPlus, Users } from 'lucide-react';
import Modal from '../ui/Modal';
import Switch from '../ui/Switch';
import Select from '../ui/Select';
import { inputClass } from '../ui/FormField';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { clearPartnerDraw, createRegistration, revealPartnerDraw, savePartnerDraw, updateRegistration, updateRegistrationStatus } from '../../data/eventsApi';
import { formatRating, pairRating, pairsFromRegistrations, ratingBands, revealDurationMs } from '../../utils/partnerDraw';
import { exportPng } from '../../utils/exportImage';
import AddPlayerModal from './AddPlayerModal';
import PartnerDrawModal from './PartnerDrawModal';

// The four steps of a random partner category, shown above the panel and the
// brackets so the organizer always knows what comes next.
export function PartnerSteps({ step }) {
  const steps = ['Players', 'Partners', 'Brackets', 'Matches'];
  return (
    <ol className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 text-xs font-bold [scrollbar-width:none]" aria-label="Random partner setup">
      {steps.map((label, i) => {
        const n = i + 1;
        const state = n < step ? 'done' : n === step ? 'now' : 'next';
        return (
          <li key={label} className="flex shrink-0 items-center gap-1.5">
            <span
              aria-current={state === 'now' ? 'step' : undefined}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 ring-1 ${
                state === 'now'
                  ? 'bg-brand-600 text-white ring-brand-600'
                  : state === 'done'
                    ? 'bg-brand-50 text-brand-700 ring-brand-200'
                    : 'bg-white text-ink-400 ring-ink-200'
              }`}
            >
              {state === 'done' ? <CheckCircle2 size={12} /> : <span className="tabular-nums">{n}</span>}
              {label}
            </span>
            {n < steps.length && <MoveRight size={12} className="text-ink-300" />}
          </li>
        );
      })}
    </ol>
  );
}

// Step 2 of a random partner category (no brackets yet): who's in the draw,
// fixing an odd count, drawing and revealing partners, then on to brackets.
export default function PartnerDrawPanel({
  event,
  category,
  categories,
  registrations,
  canDraw,
  canAddPlayers,
  onRegistrationsChanged,
  onCategoryPatch,
  onDrawBrackets,
}) {
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const [onlyCheckedIn, setOnlyCheckedIn] = useState(false);
  const [drawOpen, setDrawOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [fixOpen, setFixOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const pairsRef = useRef(null);

  const pairs = useMemo(() => pairsFromRegistrations(registrations), [registrations]);
  const drawn = pairs.length > 0;
  const pairedIds = useMemo(() => new Set(pairs.flatMap((p) => [p.a.id, p.b.id])), [pairs]);
  const unpaired = registrations.filter((r) => !pairedIds.has(r.id));
  const checkedIn = registrations.filter((r) => r.player1_checked_in_at);
  const pool = onlyCheckedIn ? checkedIn : registrations;
  const odd = pool.length % 2 === 1;
  const revealedAt = category.partner_drawn_at ? new Date(category.partner_drawn_at) : null;
  const revealing = revealedAt && Date.now() < revealedAt.getTime() + revealDurationMs(pairs.length);
  const bands = useMemo(() => ratingBands(pool), [pool]);
  // Re-render once the reveal has finished playing on screens.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!revealing) return undefined;
    const left = revealedAt.getTime() + revealDurationMs(pairs.length) - Date.now();
    const id = setTimeout(() => setTick((t) => t + 1), Math.max(0, left) + 50);
    return () => clearTimeout(id);
  }, [revealing, revealedAt, pairs.length]);

  const handleSave = async (newPairs, reveal) => {
    try {
      await savePartnerDraw(category.id, newPairs, reveal);
      onCategoryPatch({ partner_drawn_at: reveal ? new Date().toISOString() : null });
      await onRegistrationsChanged();
      setDrawOpen(false);
      pushToast(reveal ? 'Partners drawn — the reveal is playing on screens now' : 'Partners saved. Reveal them on screens when you’re ready.', 'success');
    } catch (e) {
      pushToast(e.message, 'error');
      throw e;
    }
  };

  const reveal = async () => {
    setBusy('reveal');
    try {
      const at = await revealPartnerDraw(category.id);
      onCategoryPatch({ partner_drawn_at: at });
      pushToast('The reveal is playing on the TV and the event page', 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const redraw = async () => {
    const ok = await confirm({
      title: 'Redraw partners?',
      message: 'The current pairs are cleared. Players and their ratings stay as they are.',
      confirmLabel: 'Clear pairs',
    });
    if (!ok) return;
    setBusy('redraw');
    try {
      await clearPartnerDraw(category.id);
      onCategoryPatch({ partner_drawn_at: null });
      await onRegistrationsChanged();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const download = async () => {
    if (!pairsRef.current) return;
    setBusy('download');
    try {
      const dataUrl = await exportPng(pairsRef.current, { backgroundColor: '#ffffff', pixelRatio: 2 });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${category.name} - partners.png`;
      a.click();
    } catch (e) {
      pushToast(e.message || 'Couldn’t make the image', 'error');
    } finally {
      setBusy(null);
    }
  };

  const addPlayer = async (payload) => {
    try {
      await createRegistration({ event_id: event.id, ...payload });
      await onRegistrationsChanged();
    } catch (e) {
      pushToast(e.message, 'error');
      throw e;
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 font-display text-base font-bold text-ink-900">
              <Shuffle size={16} className="text-brand-600" /> Partners · {category.name}
            </h2>
            <p className="text-xs text-ink-500">
              {registrations.length} approved {registrations.length === 1 ? 'player' : 'players'} · {checkedIn.length} checked in ·{' '}
              {category.partner_balance ? 'balanced by rating' : 'fully random'}
            </p>
          </div>
          {canAddPlayers && !drawn && (
            <button
              onClick={() => setAddOpen(true)}
              className="press-scale flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50"
            >
              <UserPlus size={13} /> Add player
            </button>
          )}
        </div>

        {!drawn ? (
          <>
            <label className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-ink-50 px-3 py-2.5">
              <span className="min-w-0 text-sm">
                <span className="font-semibold text-ink-800">Only checked-in players</span>
                <span className="block text-xs text-ink-500">For a draw on the day: leaves out anyone who hasn’t arrived.</span>
              </span>
              <Switch checked={onlyCheckedIn} onChange={setOnlyCheckedIn} />
            </label>

            {pool.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-ink-200 px-4 py-6 text-center text-sm text-ink-500">
                {onlyCheckedIn ? 'Nobody has checked in yet.' : 'No approved players yet. Approve sign-ups or add players first.'}
              </p>
            ) : (
              <div className="mt-4 flex flex-col gap-3">
                {bands.map(([band, list]) => (
                  <div key={band}>
                    <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                      {band === 'Unrated' ? 'No rating' : `Rating ${band}+`} · {list.length}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {list.map((r) => (
                        <span key={r.id} className="flex items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-100">
                          {r.player1_checked_in_at && <QrCode size={11} className="text-brand-600" aria-label="Checked in" />}
                          {r.player_name}
                          {r.player_rating != null && <span className="tabular-nums text-ink-400">{formatRating(r.player_rating)}</span>}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {odd && (
              <div className="mt-4 flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
                <span className="flex items-start gap-2">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                  <span>
                    <span className="font-bold">1 player without a partner.</span> {pool.length === 1 ? 'One player can’t be paired yet.' : `${pool.length} players can’t all be paired.`} Add a player, move one to
                    another level, or put one on the waiting list.
                  </span>
                </span>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {canAddPlayers && (
                    <button onClick={() => setAddOpen(true)} className="press-scale rounded-full bg-white px-3 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">
                      Add player
                    </button>
                  )}
                  {canAddPlayers && (
                    <button onClick={() => setFixOpen(true)} className="press-scale rounded-full bg-white px-3 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">
                      Move or wait-list one
                    </button>
                  )}
                </div>
              </div>
            )}

            {canDraw && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  onClick={() => setDrawOpen(true)}
                  disabled={odd || pool.length < 2}
                  title={odd ? 'Fix the odd number of players first' : undefined}
                  className="press-scale inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Shuffle size={14} /> Draw partners{pool.length >= 2 && !odd ? ` (${pool.length / 2} pairs)` : ''}
                </button>
                <span className="text-xs text-ink-500">You can check and swap players before saving.</span>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              {revealedAt ? (
                <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700 ring-1 ring-emerald-200">
                  <Radio size={12} className={revealing ? 'animate-pulse' : ''} />
                  {revealing ? 'Revealing on screens now' : `Shown on screens since ${revealedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
                </span>
              ) : (
                <span className="flex items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 font-bold text-ink-600 ring-1 ring-ink-200">
                  Not shown on screens yet
                </span>
              )}
              <span className="text-ink-500">{pairs.length} pairs</span>
            </div>

            {unpaired.length > 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>
                  <span className="font-bold">
                    {unpaired.length} {unpaired.length === 1 ? 'player has' : 'players have'} no partner:
                  </span>{' '}
                  {unpaired.map((r) => r.player_name).join(', ')}. Redraw partners to include {unpaired.length === 1 ? 'them' : 'everyone'}.
                </span>
              </div>
            )}

            <div ref={pairsRef} className="mt-3 grid grid-cols-1 gap-2 bg-white sm:grid-cols-2 xl:grid-cols-3">
              {pairs.map((pair) => (
                <div key={pair.order} className="flex items-center gap-2.5 rounded-xl bg-ink-50 px-3 py-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-xs font-extrabold tabular-nums text-brand-700 ring-1 ring-brand-200">
                    {pair.order}
                  </span>
                  <div className="min-w-0 flex-1 text-sm font-semibold leading-tight text-ink-800">
                    <div className="truncate">
                      {pair.a.player_name}
                      {pair.a.player_rating != null && <span className="ml-1 text-xs tabular-nums text-ink-400">{formatRating(pair.a.player_rating)}</span>}
                    </div>
                    <div className="truncate">
                      {pair.b.player_name}
                      {pair.b.player_rating != null && <span className="ml-1 text-xs tabular-nums text-ink-400">{formatRating(pair.b.player_rating)}</span>}
                    </div>
                  </div>
                  {pairRating(pair) != null && (
                    <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-bold tabular-nums text-ink-600 ring-1 ring-ink-200" title="Average rating">
                      {formatRating(pairRating(pair))}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {canDraw && (
                <button
                  onClick={onDrawBrackets}
                  className="press-scale inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-brand-700"
                >
                  <Shuffle size={14} /> Next: draw brackets
                </button>
              )}
              {canDraw && !revealedAt && (
                <button
                  onClick={reveal}
                  disabled={busy === 'reveal'}
                  className="press-scale inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50"
                >
                  {busy === 'reveal' ? <Loader2 size={14} className="animate-spin" /> : <Radio size={14} />} Reveal on screens
                </button>
              )}
              <button
                onClick={download}
                disabled={busy === 'download'}
                className="press-scale inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50"
              >
                {busy === 'download' ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Download image
              </button>
              {canDraw && (
                <button
                  onClick={redraw}
                  disabled={busy === 'redraw'}
                  className="press-scale inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-ink-600 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50"
                >
                  <RotateCcw size={14} /> Redraw
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {drawOpen && (
        <PartnerDrawModal
          category={category}
          players={pool}
          allowSameClub={!!event.randomizer_allow_same_club}
          onSave={handleSave}
          onClose={() => setDrawOpen(false)}
        />
      )}

      {addOpen && (
        <AddPlayerModal categories={[category]} defaultCategoryId={category.id} onAdd={addPlayer} onClose={() => setAddOpen(false)} />
      )}

      {fixOpen && (
        <OddPlayerModal
          players={pool}
          category={category}
          levels={categories.filter((c) => c.id !== category.id && c.random_partner)}
          onDone={async () => {
            setFixOpen(false);
            await onRegistrationsChanged();
          }}
          onClose={() => setFixOpen(false)}
        />
      )}
    </div>
  );
}

// Pick one player and either move them to another level (another random
// partner category) or put them on the waiting list.
function OddPlayerModal({ players, category, levels, onDone, onClose }) {
  const { pushToast } = useToast();
  const [playerId, setPlayerId] = useState('');
  const [levelId, setLevelId] = useState(levels[0]?.id || '');
  const [saving, setSaving] = useState(false);
  const sorted = useMemo(() => [...players].sort((a, b) => a.player_name.localeCompare(b.player_name)), [players]);

  const run = async (action) => {
    if (!playerId) return;
    setSaving(true);
    try {
      if (action === 'move') await updateRegistration(playerId, { category_id: levelId });
      else await updateRegistrationStatus(playerId, 'waitlisted');
      const name = players.find((p) => p.id === playerId)?.player_name;
      pushToast(action === 'move' ? `${name} moved to ${levels.find((l) => l.id === levelId)?.name}` : `${name} is on the waiting list`, 'success');
      await onDone();
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Even out the players" icon={Users} maxWidth="max-w-md">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-ink-600">
          {category.name} has an odd number of players. Pick one to move to another level or to put on the waiting list.
        </p>
        <Select value={playerId} onChange={(e) => setPlayerId(e.target.value)} className={inputClass} aria-label="Player">
          <option value="">Choose a player…</option>
          {sorted.map((p) => (
            <option key={p.id} value={p.id}>
              {p.player_name}
              {p.player_rating != null ? ` (${formatRating(p.player_rating)})` : ''}
            </option>
          ))}
        </Select>
        {levels.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl bg-ink-50 p-3">
            <span className="text-xs font-bold text-ink-500">Move to another level</span>
            <div className="flex gap-2">
              <Select value={levelId} onChange={(e) => setLevelId(e.target.value)} className={inputClass} wrapperClassName="flex-1" aria-label="Level">
                {levels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
              <button
                onClick={() => run('move')}
                disabled={!playerId || saving}
                className="press-scale shrink-0 rounded-full bg-brand-600 px-4 text-sm font-bold text-white hover:bg-brand-700 disabled:opacity-50"
              >
                Move
              </button>
            </div>
          </div>
        )}
        <button
          onClick={() => run('waitlist')}
          disabled={!playerId || saving}
          className="press-scale inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold text-violet-700 ring-1 ring-violet-200 hover:bg-violet-50 disabled:opacity-50"
        >
          <ListOrdered size={14} /> Put on the waiting list
        </button>
      </div>
    </Modal>
  );
}

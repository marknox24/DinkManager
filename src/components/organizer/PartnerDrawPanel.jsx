import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, Layers, ListOrdered, Loader2, MoveRight, QrCode, Radio, RotateCcw, Shuffle, UserPlus, Users } from 'lucide-react';
import Modal from '../ui/Modal';
import Switch from '../ui/Switch';
import Select from '../ui/Select';
import { inputClass } from '../ui/FormField';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { clearPartnerDraw, createRegistration, revealPartnerDraw, savePartnerDraw, updateCategory, updateRegistration, updateRegistrationStatus } from '../../data/eventsApi';
import { formatRating, levelCheck, pairRating, pairsFromRegistrations, ratingBands, revealDurationMs } from '../../utils/partnerDraw';
import { blockedOf, comboLabel, groupByLevel, levelsOf, playerLevel, rulesSummary, toneFor } from '../../utils/partnerLevels';
import { usesPlacementDraw } from '../../utils/placementDraw';
import { exportPng } from '../../utils/exportImage';
import AddPlayerModal from './AddPlayerModal';
import { offeredShirtSizes } from '../../utils/shirtSizes';
import PartnerDrawModal from './PartnerDrawModal';
import PartnerRulesEditor from './PartnerRulesEditor';

// The four steps of a random partner category, shown above the panel and the
// brackets so the organizer always knows what comes next.
export function PartnerSteps({ step, placement = false }) {
  const steps = ['Players', 'Partners', placement ? 'Placement draw' : 'Brackets', 'Matches'];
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
  // The rules being edited in the sheet. Saved to the database on every
  // change, but handed to the page only when the sheet closes: patching the
  // category reloads this panel.
  const [rulesDraft, setRulesDraft] = useState(null);
  const [movePlayer, setMovePlayer] = useState(null);
  const [dragOver, setDragOver] = useState(null);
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
  // Skill levels (utils/partnerLevels.js): players grouped by level, and
  // whether the counts let every pair follow the "can't be partners" rules.
  const levels = useMemo(() => levelsOf(category), [category]);
  const blocked = useMemo(() => blockedOf(category, levels), [category, levels]);
  const groups = useMemo(() => groupByLevel(pool, levels), [pool, levels]);
  const check = useMemo(() => (levels.length ? levelCheck(pool, { levels, blocked }) : null), [pool, levels, blocked]);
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

  // Move a player to another skill level, with Undo on the toast.
  const moveToLevel = async (player, level) => {
    const from = player.player_level ?? null;
    if ((from || '').toLowerCase() === (level || '').toLowerCase()) return;
    try {
      await updateRegistration(player.id, { player_level: level });
      await onRegistrationsChanged();
      pushToast(`${player.player_name} moved to ${level}`, 'success', 6000, {
        label: 'Undo',
        onClick: async () => {
          try {
            await updateRegistration(player.id, { player_level: from });
            await onRegistrationsChanged();
          } catch (e) {
            pushToast(e.message, 'error');
          }
        },
      });
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const saveRules = async (next) => {
    setRulesDraft(next);
    try {
      await updateCategory(category.id, { partner_blocked: next.length ? next : null });
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const closeRules = () => {
    const next = rulesDraft;
    setRulesDraft(null);
    if (next) onCategoryPatch({ partner_blocked: next.length ? next : null });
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

            {levels.length > 0 && pool.length > 0 && (
              <ReadinessBar
                check={check}
                groups={groups}
                blocked={blocked}
                odd={odd}
                canMove={canAddPlayers}
                onMove={moveToLevel}
                onDrawAnyway={canDraw && !odd ? () => setDrawOpen(true) : null}
              />
            )}

            {levels.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-ink-50 px-3 py-2.5 text-xs">
                <span className="flex min-w-0 items-start gap-1.5 text-ink-700">
                  <Layers size={13} className="mt-0.5 shrink-0 text-brand-600" />
                  <span>
                    <span className="font-bold text-ink-900">Can&apos;t be partners:</span> {rulesSummary(blocked, levels)}
                  </span>
                </span>
                {canDraw && (
                  <button
                    type="button"
                    onClick={() => setRulesDraft(blocked)}
                    className="press-scale min-h-8 shrink-0 rounded-full bg-white px-3 font-bold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-50"
                  >
                    Edit
                  </button>
                )}
              </div>
            )}

            {pool.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-ink-200 px-4 py-6 text-center text-sm text-ink-500">
                {onlyCheckedIn ? 'Nobody has checked in yet.' : 'No approved players yet. Approve sign-ups or add players first.'}
              </p>
            ) : levels.length > 0 ? (
              <div className={`mt-4 grid grid-cols-1 gap-3 ${groups.length === 2 ? 'md:grid-cols-2' : groups.length >= 3 ? 'md:grid-cols-2 xl:grid-cols-3' : ''}`}>
                {groups.map((g) => {
                  const tone = toneFor(levels, g.level);
                  return (
                    <div
                      key={g.name}
                      onDragOver={(e) => {
                        if (!canAddPlayers || !g.level) return;
                        e.preventDefault();
                        setDragOver(g.name);
                      }}
                      onDragLeave={() => setDragOver((d) => (d === g.name ? null : d))}
                      onDrop={(e) => {
                        setDragOver(null);
                        const id = e.dataTransfer.getData('text/plain');
                        const player = pool.find((r) => r.id === id);
                        if (player && g.level) moveToLevel(player, g.level);
                      }}
                      className={`rounded-xl p-2.5 ring-1 transition-colors duration-150 ${dragOver === g.name ? 'bg-brand-50 ring-brand-300' : 'bg-ink-50/70 ring-ink-100'}`}
                    >
                      <div className="mb-2 flex items-center gap-1.5 px-0.5 text-xs font-bold text-ink-700">
                        <span className={`h-2.5 w-2.5 rounded-full ${tone.dot}`} aria-hidden="true" />
                        {g.name}
                        <span className="tabular-nums text-ink-400">· {g.players.length}</span>
                      </div>
                      {g.players.length === 0 ? (
                        <p className="px-0.5 pb-1 text-xs text-ink-400">Nobody yet.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {[...g.players]
                            .sort((x, y) => (y.player_rating ?? -1) - (x.player_rating ?? -1) || x.player_name.localeCompare(y.player_name))
                            .map((r) => (
                              <button
                                key={r.id}
                                type="button"
                                draggable={canAddPlayers}
                                onDragStart={(e) => e.dataTransfer.setData('text/plain', r.id)}
                                onClick={() => canAddPlayers && setMovePlayer(r)}
                                disabled={!canAddPlayers}
                                aria-label={canAddPlayers ? `${r.player_name}, ${g.name}. Move to another level` : undefined}
                                title={canAddPlayers ? 'Tap to move to another level (or drag on a computer)' : undefined}
                                className="press-scale flex min-h-8 items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-ink-700 ring-1 ring-ink-100 hover:ring-brand-300 disabled:cursor-default disabled:hover:ring-ink-100"
                              >
                                {r.player1_checked_in_at && <QrCode size={11} className="text-brand-600" aria-label="Checked in" />}
                                {r.player_name}
                                {r.player_rating != null && <span className="tabular-nums text-ink-400">{formatRating(r.player_rating)}</span>}
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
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
                    another category, or put one on the waiting list.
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
                    {[pair.a, pair.b].map((pl) => (
                      <div key={pl.id} className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate">{pl.player_name}</span>
                        {levels.length > 0 && <LevelDot levels={levels} name={playerLevel(pl, levels)} />}
                        {pl.player_rating != null && <span className="text-xs tabular-nums text-ink-400">{formatRating(pl.player_rating)}</span>}
                      </div>
                    ))}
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
                  <Shuffle size={14} /> {usesPlacementDraw(category) ? 'Next: draw the placement round' : 'Next: draw brackets'}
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

      {rulesDraft && (
        <Modal open onClose={closeRules} title="Can’t be partners" icon={Layers} maxWidth="max-w-lg">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-ink-600">Choose which levels the draw keeps apart in {category.name}. This is the same setting as in the category editor.</p>
            <PartnerRulesEditor levels={levels} blocked={rulesDraft} onChange={saveRules} />
            <button
              type="button"
              onClick={closeRules}
              className="press-scale self-end rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white hover:bg-brand-700"
            >
              Done
            </button>
          </div>
        </Modal>
      )}

      {movePlayer && (
        <Modal open onClose={() => setMovePlayer(null)} title={`Move ${movePlayer.player_name}`} icon={Layers} maxWidth="max-w-sm">
          <div className="flex flex-col gap-2">
            <p className="text-sm text-ink-600">
              Now {playerLevel(movePlayer, levels) ? <span className="font-bold">{playerLevel(movePlayer, levels)}</span> : 'without a level'}. Move to:
            </p>
            {levels.map((l) => {
              const current = playerLevel(movePlayer, levels) === l.name;
              const count = groups.find((g) => g.level === l.name)?.players.length || 0;
              return (
                <button
                  key={l.name}
                  type="button"
                  disabled={current}
                  onClick={() => {
                    const pl = movePlayer;
                    setMovePlayer(null);
                    moveToLevel(pl, l.name);
                  }}
                  className="press-scale flex min-h-12 items-center gap-2.5 rounded-xl px-3.5 text-left text-sm font-bold text-ink-800 ring-1 ring-ink-200 hover:bg-ink-50 disabled:cursor-default disabled:bg-ink-50 disabled:text-ink-400"
                >
                  <span className={`h-2.5 w-2.5 rounded-full ${toneFor(levels, l.name).dot}`} aria-hidden="true" />
                  <span className="flex-1">{l.name}</span>
                  <span className="text-xs font-semibold tabular-nums text-ink-400">{current ? 'Current' : `${count} ${count === 1 ? 'player' : 'players'}`}</span>
                </button>
              );
            })}
          </div>
        </Modal>
      )}

      {addOpen && (
        <AddPlayerModal
          categories={[category]}
          defaultCategoryId={category.id}
          shirtSizes={event?.ask_shirt_size ? offeredShirtSizes(event) : null}
          onAdd={addPlayer}
          onClose={() => setAddOpen(false)}
        />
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

// Pick one player and either move them to another category (another random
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
          {category.name} has an odd number of players. Pick one to move to another category or to put on the waiting list.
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
            <span className="text-xs font-bold text-ink-500">Move to another category</span>
            <div className="flex gap-2">
              <Select value={levelId} onChange={(e) => setLevelId(e.target.value)} className={inputClass} wrapperClassName="flex-1" aria-label="Category">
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

function LevelDot({ levels, name }) {
  const tone = toneFor(levels, name);
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-ink-500 ring-1 ring-ink-100">
      <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
      {name || 'No level'}
    </span>
  );
}

// One line above the players: can every pair follow the rules with the
// current numbers? If not, how many pairs will break which rule, and the one
// move that helps most (one tap), or draw anyway.
function ReadinessBar({ check, groups, blocked, odd, canMove, onMove, onDrawAnyway }) {
  if (!check) return null;
  const counts = groups
    .filter((g) => g.players.length)
    .map((g) => `${g.players.length} ${g.name}`)
    .join(' · ');
  const noLevel = groups.find((g) => !g.level)?.players.length || 0;
  if (check.breaking === 0) {
    return (
      <div className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900">
        <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
        <span>
          <span className="font-bold">
            {check.total} players · {check.pairs} pairs{blocked.length ? ' · all rules met' : ''}.
          </span>{' '}
          {odd ? 'Fix the odd number below, then draw.' : 'Ready to draw.'} <span className="text-emerald-800/80">{counts}</span>
          {noLevel > 0 && <span className="block text-xs text-emerald-800/80">{noLevel} without a level can be paired with anyone.</span>}
        </span>
      </div>
    );
  }
  const s = check.suggestion;
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
      <span className="flex items-start gap-2">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <span>
          <span className="font-bold">{counts}</span> → {check.breaking} {check.breaking === 1 ? 'pair' : 'pairs'} will be{' '}
          {check.breakingCombos.map(comboLabel).join(' or ')}.
          {s && <span className="block text-xs">Moving one player fixes {s.after === 0 ? 'it' : `${check.breaking - s.after} of them`}.</span>}
        </span>
      </span>
      <div className="flex shrink-0 flex-wrap gap-1.5">
        {s && canMove && (
          <button
            type="button"
            onClick={() => onMove(s.player, s.to)}
            className="press-scale min-h-8 rounded-full bg-white px-3 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"
          >
            Move {s.player.player_name} to {s.to}
          </button>
        )}
        {onDrawAnyway && (
          <button
            type="button"
            onClick={onDrawAnyway}
            className="press-scale min-h-8 rounded-full px-3 py-1.5 text-xs font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100"
          >
            Draw anyway
          </button>
        )}
      </div>
    </div>
  );
}


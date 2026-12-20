import { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, ImagePlus, ListOrdered, Pencil, Trash2, Trophy } from 'lucide-react';
import { CURRENCIES, MATCH_FORMATS, MATCH_TYPES } from '../../data/constants';
import { isDoubleElimination } from '../../utils/formats';
import { getEventMediaUrl, uploadEventMedia } from '../../data/eventsApi';
import { PLAYOFF_STAGES, deriveLadderFromPlan } from '../../data/playoffApi';
import { PPL_LABEL, isPplPlan, semifinalPairing, usesPointsSeeding } from '../../utils/playoffLadder';
import { useToast } from '../../context/ToastContext';
import FormField, { inputClass, textareaClass } from '../ui/FormField';
import Select from '../ui/Select';
import ImageDropzone from '../ui/ImageDropzone';
import Switch from '../ui/Switch';
import FormattableTextarea from '../ui/FormattableTextarea';
import PlayoffStagesEditor from './PlayoffStagesEditor';
import QualificationEditor from './QualificationEditor';
import TieBreakerFields from './TieBreakerFields';
import UmpireRulesFields from './UmpireRulesFields';

// One category card. Collapsed it reads as a summary (name, format, fee and
// whether a knockout stage is set); "Edit" opens it into numbered sections
// so a first-time organizer can work top to bottom. The name is a normal
// labelled field inside, not a borderless input in the header, so nobody
// has to guess that the title is editable.

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

function Section({ n, title, hint, children }) {
  return (
    <section className="rounded-2xl border border-ink-100 bg-white p-4">
      <div className="mb-3 flex items-start gap-2.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink-900 text-[11px] font-extrabold text-white">{n}</span>
        <div>
          <h4 className="text-sm font-bold text-ink-900">{title}</h4>
          {hint && <p className="text-xs text-ink-500">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}
export default function CategoryEditor({ eventId, category, onSave, onDelete, defaultOpen = false }) {
  const { pushToast } = useToast();
  const [local, setLocal] = useState(category);
  const [customMatchType, setCustomMatchType] = useState(!MATCH_TYPES.includes(category.match_type));
  const [customFormat, setCustomFormat] = useState(!MATCH_FORMATS.includes(category.format));
  const [uploadingImage, setUploadingImage] = useState(false);
  const [playoffOpen, setPlayoffOpen] = useState(false);
  const [expanded, setExpanded] = useState(defaultOpen);
  const [extrasOpen, setExtrasOpen] = useState(false);

  const set = (field, value) => setLocal((prev) => ({ ...prev, [field]: value }));

  // Build each save from the newest values, even when two changes land
  // before React re-renders (otherwise the second save drops the first).
  const latestRef = useRef(local);
  latestRef.current = local;
  const commit = (patch) => {
    const next = { ...latestRef.current, ...patch };
    latestRef.current = next;
    setLocal(next);
    onSave(next);
  };

  const ladderSummary = (() => {
    if (!local.playoff_enabled) return '';
    const ladder = deriveLadderFromPlan(local);
    if (!ladder.valid) return 'Invalid setup';
    const stages = ladder.levels.map((l) => PLAYOFF_STAGES[l.kind].short).join(' → ');
    if (isPplPlan(local)) return `${PPL_LABEL} · ${local.playoff_pool_count} groups · ${stages}`;
    return usesPointsSeeding(local, ladder) ? `${stages} · SF by points (${semifinalPairing(local).label})` : stages;
  })();

  const handleImageUpload = async (file) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const { path } = await uploadEventMedia(eventId, file);
      commit({ image_path: path });
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const isRR = /round robin/i.test(local.format || '');
  const summary = [
    local.random_partner ? `${local.match_type} (random partner)` : local.match_type,
    local.format,
    local.fee_amount > 0 ? `${local.fee_amount} ${local.fee_currency}` : 'Free',
    local.max_slots ? `Max ${local.max_slots}` : null,
    local.registration_closed ? 'Registration closed' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const extrasFilled = [
    local.description ? 'Description' : null,
    local.image_path ? 'Image' : null,
    local.qualification?.length ? `${local.qualification.length} requirement${local.qualification.length === 1 ? '' : 's'}` : null,
    local.qualification_notes || local.disqualification_notes ? 'Rules' : null,
  ].filter(Boolean);
  let n = 0;
  const next = () => ++n;

  return (
    <div className={`overflow-hidden rounded-2xl border bg-white shadow-sm transition-colors ${expanded ? 'border-brand-200' : 'border-ink-100'}`}>
      <div className="flex items-center gap-2 px-3 py-3 sm:px-4">
        <button type="button" onClick={() => setExpanded((e) => !e)} aria-expanded={expanded} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left">
          {local.image_path ? (
            <img loading="lazy" decoding="async" src={getEventMediaUrl(local.image_path)} alt="" className="h-10 w-10 shrink-0 rounded-lg border border-ink-200 object-cover" />
          ) : (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-500">
              <Trophy size={16} />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-bold text-ink-900">{local.name || 'Untitled category'}</span>
            <span className="block truncate text-xs text-ink-500">{summary}</span>
            {isRR && (
              <span
                className={`mt-1 inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  local.playoff_enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
                }`}
              >
                {local.playoff_enabled ? <CheckCircle2 size={11} className="shrink-0" /> : <AlertCircle size={11} className="shrink-0" />}
                <span className="truncate">{local.playoff_enabled ? `Knockout: ${ladderSummary}` : 'No knockout yet'}</span>
              </span>
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold ${press} ${
            expanded ? 'text-ink-600 hover:bg-ink-100' : 'border border-ink-200 text-ink-700 hover:border-brand-300 hover:text-brand-700'
          }`}
        >
          {expanded ? (
            <>
              Close <ChevronDown size={14} className="rotate-180" />
            </>
          ) : (
            <>
              <Pencil size={13} /> Edit
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div className="flex flex-col gap-3 border-t border-ink-100 bg-ink-50/50 p-3 sm:p-4">
          <Section n={next()} title="Name & format" hint="What players see when they pick a category.">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="Category name" className="sm:col-span-2">
                <input
                  value={local.name}
                  onChange={(e) => set('name', e.target.value)}
                  onBlur={() => commit({ name: local.name })}
                  placeholder="e.g. Men's Doubles 3.5"
                  className={inputClass}
                />
              </FormField>
                <FormField label="Match type">
                  {customMatchType ? (
                    <input
                      value={local.match_type}
                      onChange={(e) => set('match_type', e.target.value)}
                      onBlur={() => commit({ match_type: local.match_type })}
                      className={inputClass}
                    />
                  ) : (
                    <Select
                      value={local.match_type}
                      onChange={(e) => {
                        if (e.target.value === 'Custom') {
                          setCustomMatchType(true);
                          set('match_type', '');
                        } else {
                          // Random partner is a doubles-only option.
                          commit({ match_type: e.target.value, ...(/doubles/i.test(e.target.value) ? {} : { random_partner: false }) });
                        }
                      }}
                      className={inputClass}
                    >
                      {MATCH_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </Select>
                  )}
                </FormField>
                <FormField label="Format">
                  {customFormat ? (
                    <input
                      value={local.format}
                      onChange={(e) => set('format', e.target.value)}
                      onBlur={() => commit({ format: local.format })}
                      className={inputClass}
                    />
                  ) : (
                    <Select
                      value={local.format}
                      onChange={(e) => {
                        if (e.target.value === 'Custom') {
                          setCustomFormat(true);
                          set('format', '');
                        } else {
                          const nextFormat = e.target.value;
                          const patch = { format: nextFormat };
                          // Switching away from a Round-Robin-family format
                          // strands stale playoff/pool config — the Playoffs
                          // section below hides itself for this format, but
                          // that doesn't clear the underlying fields, so a
                          // category that once had playoffs configured could
                          // still show a leftover "Playoffs" tree/badge
                          // elsewhere after being switched to e.g. Single
                          // Elimination. Clear it in the same commit.
                          if (!/round robin/i.test(nextFormat)) {
                            patch.playoff_enabled = false;
                            patch.playoff_pool_count = null;
                            patch.playoff_pool_pairs = [];
                            patch.playoff_advance_per_pool = 2;
                            patch.playoff_third_place = true;
                            patch.playoff_semifinal_seeding = 'crossover';
                          }
                          commit(patch);
                        }
                      }}
                      className={inputClass}
                    >
                      {MATCH_FORMATS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </Select>
                  )}
                </FormField>
                {isDoubleElimination(local.format) && (
                  <>
                    <FormField
                      label="Grand Final"
                      hint="Used when Round 1 is generated; a bracket already drawn keeps the choice it was drawn with."
                    >
                      <Select
                        value={local.elim_grand_final_reset === false ? 'single' : 'reset'}
                        onChange={(e) => commit({ elim_grand_final_reset: e.target.value === 'reset' })}
                        className={inputClass}
                      >
                        <option value="reset">Reset match if needed (everyone loses twice)</option>
                        <option value="single">One Grand Final match</option>
                      </Select>
                    </FormField>
                    <p className="self-center rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600">
                      Works with any number of players — 6, 10, 12, 14, 16 and more. The bracket rounds up to 4, 8, 16, 32 or 64
                      spots, and the empty spots are byes for the top seeds (draw order is the seeding).
                    </p>
                  </>
                )}
                {/doubles/i.test(local.match_type || '') && (
                  <div className="flex flex-col gap-3 rounded-2xl border border-ink-100 bg-ink-50/60 p-3 sm:col-span-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-ink-900">Random partner</div>
                        <p className="text-xs text-ink-500">
                          Players register alone. You draw partners before play (Brackets page), then any format above works as usual.
                          Turn this on before registration opens.
                        </p>
                      </div>
                      <Switch checked={!!local.random_partner} onChange={(on) => commit({ random_partner: on })} />
                    </div>
                    {local.random_partner && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FormField label="Pairing" hint="Balanced pairs a stronger player with a weaker one, using ratings.">
                          <Select
                            value={local.partner_balance ? 'balance' : 'random'}
                            onChange={(e) => commit({ partner_balance: e.target.value === 'balance' })}
                            className={inputClass}
                          >
                            <option value="random">Fully random</option>
                            <option value="balance">Balance by rating</option>
                          </Select>
                        </FormField>
                        <FormField label="Ask players for their rating" hint="e.g. DUPR 3.25. You can also enter or fix it yourself.">
                          <Select value={local.ask_rating || 'off'} onChange={(e) => commit({ ask_rating: e.target.value })} className={inputClass}>
                            <option value="off">Don't ask</option>
                            <option value="optional">Optional</option>
                            <option value="required">Required</option>
                          </Select>
                        </FormField>
                      </div>
                    )}
                  </div>
                )}
            </div>
          </Section>

          <Section n={next()} title="Slots & fee" hint="How many can join and what they pay.">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Max slots" hint={`How many ${local.random_partner ? 'players' : 'teams'} can join. Leave empty for no limit.`}>
                  <input
                    type="number"
                    min={0}
                    value={local.max_slots ?? ''}
                    onChange={(e) => set('max_slots', e.target.value === '' ? null : parseInt(e.target.value, 10))}
                    onBlur={() => commit({ max_slots: local.max_slots })}
                    className={inputClass}
                  />
                </FormField>
                <FormField label={local.random_partner ? 'Registration fee per player' : 'Registration fee per team'} hint="Enter 0 if it's free.">
                  <div className="flex gap-1.5">
                    <Select
                      value={local.fee_currency}
                      onChange={(e) => commit({ fee_currency: e.target.value })}
                      className={`${inputClass} w-[6rem] shrink-0 pl-2.5`}
                      dense
                    >
                      {CURRENCIES.map((c) => (
                        <option key={c.code} value={c.code} title={c.name}>
                          {c.code}
                        </option>
                      ))}
                    </Select>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={local.fee_amount}
                      onChange={(e) => set('fee_amount', e.target.value)}
                      onBlur={() => commit({ fee_amount: parseFloat(local.fee_amount) || 0 })}
                      className={inputClass}
                    />
                  </div>
                </FormField>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-ink-200 bg-white px-3.5 py-3">
              <div>
                <div className="text-sm font-semibold text-ink-800">Accepting registrations</div>
                <div className="text-xs text-ink-500">
                  When off (or when Max slots is reached), new players can only join the waiting list — no payment asked.
                </div>
              </div>
              <Switch checked={!local.registration_closed} onChange={(open) => commit({ registration_closed: !open })} />
            </div>
          </Section>

          <Section
            n={next()}
            title="How it's played"
            hint={isRR ? 'Pool play (round robin), then — if you set one up — a knockout stage for the top teams.' : 'Timing used to estimate the schedule.'}
          >
            {/* Pool play first, then the knockout: same order as the event day. */}
            {isRR && (
              <div className="mb-4 rounded-2xl border-2 border-brand-200 bg-brand-50/40 p-4">
                <div className="mb-3 flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
                    <ListOrdered size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h5 className="text-sm font-bold text-ink-900">Round Robin Settings</h5>
                    <p className="text-xs leading-snug text-ink-600">How teams are ranked in each pool. This decides the standings and who goes through to the knockout.</p>
                  </div>
                </div>
                <div className="mb-1.5 text-xs font-bold text-ink-700">If teams finish level on wins</div>
                <TieBreakerFields value={local.tie_breakers} onChange={(tie_breakers) => commit({ tie_breakers })} />
              </div>
            )}
            {isRR && (
              <div
                className={`mb-4 rounded-2xl border-2 p-4 ${
                  local.playoff_enabled ? 'border-emerald-200 bg-emerald-50/50' : 'border-dashed border-amber-300 bg-amber-50/50'
                }`}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      local.playoff_enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                    }`}
                  >
                    <Trophy size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-ink-900">Knockout stage</div>
                    {local.playoff_enabled ? (
                      <div className="text-xs font-semibold text-emerald-800">{ladderSummary}</div>
                    ) : (
                      <div className="text-xs leading-snug text-amber-900">
                        Not set up — the pool standings will be the final result. Most tournaments send the top teams to a knockout (e.g. semifinals → final).
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlayoffOpen(true)}
                    className={`w-full shrink-0 rounded-full px-4 py-2.5 text-sm font-bold shadow-sm sm:w-auto ${press} ${
                      local.playoff_enabled ? 'border border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-50' : 'bg-brand-600 text-white hover:bg-brand-700'
                    }`}
                  >
                    {local.playoff_enabled ? 'Edit knockout stage' : 'Set up knockout stage'}
                  </button>
                </div>
              </div>
            )}
            <div className="mb-4">
              <UmpireRulesFields
                value={local.umpire_settings}
                hasKnockout={isRR && local.playoff_enabled}
                onChange={(umpire_settings) => commit({ umpire_settings })}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField label="Est. time per match (min)" hint="Used to estimate the schedule. Leave empty to use the event default.">
                  <input
                    type="number"
                    min={1}
                    value={local.estimated_match_minutes ?? ''}
                    onChange={(e) => set('estimated_match_minutes', e.target.value === '' ? null : parseInt(e.target.value, 10))}
                    onBlur={() => commit({ estimated_match_minutes: local.estimated_match_minutes })}
                    className={inputClass}
                  />
                </FormField>
            </div>
          </Section>

          <Section n={next()} title="Prizes" hint="Optional — shown on the event page.">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FormField label="🏆 Champion prize">
                <input
                  value={local.prize_champion || ''}
                  onChange={(e) => set('prize_champion', e.target.value)}
                  onBlur={() => commit({ prize_champion: local.prize_champion })}
                  className={inputClass}
                />
              </FormField>
              <FormField label="🥈 1st runner-up prize">
                <input
                  value={local.prize_runner_up || ''}
                  onChange={(e) => set('prize_runner_up', e.target.value)}
                  onBlur={() => commit({ prize_runner_up: local.prize_runner_up })}
                  className={inputClass}
                />
              </FormField>
              <FormField label="🥉 2nd runner-up prize">
                <input
                  value={local.prize_second_runner_up || ''}
                  onChange={(e) => set('prize_second_runner_up', e.target.value)}
                  onBlur={() => commit({ prize_second_runner_up: local.prize_second_runner_up })}
                  className={inputClass}
                />
              </FormField>
            </div>
          </Section>

          <section className="rounded-2xl border border-ink-100 bg-white">
            <button type="button" onClick={() => setExtrasOpen((o) => !o)} aria-expanded={extrasOpen} className="flex w-full items-center gap-2.5 p-4 text-left">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink-200 text-[11px] font-extrabold text-ink-600">{next()}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-ink-900">More info for players</span>
                <span className="block truncate text-xs text-ink-500">
                  Optional — {extrasFilled.length ? extrasFilled.join(' · ') : 'description, image, who can join (rating, age…)'}
                </span>
              </span>
              <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform duration-200 ${extrasOpen ? 'rotate-180' : ''}`} />
            </button>
            {extrasOpen && (
              <div className="flex flex-col gap-4 border-t border-ink-100 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
                <FormField label="Description" hint="Explain the skill level / qualification for this category, e.g. Intermediate, DUPR 3.0-3.5">
                  <FormattableTextarea
                    value={local.description || ''}
                    onChange={(e) => set('description', e.target.value)}
                    onBlur={() => commit({ description: local.description })}
                    placeholder="e.g. Intermediate players only (DUPR 3.0-3.5 or equivalent). Bring your own paddle."
                    className={textareaClass}
                  />
                </FormField>
                <FormField label="Category image">
                  <ImageDropzone
                    imagePath={local.image_path}
                    getUrl={getEventMediaUrl}
                    onUpload={handleImageUpload}
                    uploading={uploadingImage}
                    className="h-20 w-20"
                showLimit={false}
                    emptyIcon={ImagePlus}
                    emptyLabel="Upload"
                  />
                </FormField>
                </div>
                <div>
                  <div className="mb-1 text-xs font-bold text-ink-700">Who can join</div>
                  <p className="mb-3 text-xs text-ink-500">Shown before they register — e.g. DUPR/rating limits, age or gender, club or location, partner rules.</p>
                <QualificationEditor qualification={local.qualification || []} onChange={(qualification) => commit({ qualification })} />
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField label="Qualification notes" hint="Any additional eligibility rules in plain language.">
                    <FormattableTextarea
                      value={local.qualification_notes || ''}
                      onChange={(e) => set('qualification_notes', e.target.value)}
                      onBlur={() => commit({ qualification_notes: local.qualification_notes })}
                      placeholder="e.g. Must not have finished 1st or 2nd in an Intermediate or higher division within the last 12 months."
                      className={textareaClass}
                    />
                  </FormField>
                  <FormField label="Disqualification conditions" hint="When a registered player can be removed from this category.">
                    <FormattableTextarea
                      value={local.disqualification_notes || ''}
                      onChange={(e) => set('disqualification_notes', e.target.value)}
                      onBlur={() => commit({ disqualification_notes: local.disqualification_notes })}
                      placeholder="e.g. Players found to be misrepresenting their skill level or rating will be disqualified without refund."
                      className={textareaClass}
                    />
                  </FormField>
                </div>
                </div>
              </div>
            )}
          </section>

          <button
            type="button"
            onClick={onDelete}
            className="flex items-center gap-1.5 self-start rounded-full px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50"
          >
            <Trash2 size={13} /> Delete this category
          </button>
        </div>
      )}

      {playoffOpen && (
        <PlayoffStagesEditor
          category={local}
          startEnabled
          onSave={(patch) => {
            commit(patch);
            setPlayoffOpen(false);
          }}
          onClose={() => setPlayoffOpen(false)}
        />
      )}
    </div>
  );
}

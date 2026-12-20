import { useState } from 'react';
import { ArrowDown, ArrowUp, Lock, Plus, Scale, X } from 'lucide-react';
import { TIE_BREAKERS, TIE_BREAKER_PRESETS, cleanTieBreakers, presetFor } from '../../utils/standings';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// Round-robin tie-breakers for one category (categories.tie_breakers).
// Matches won always ranks first; the organizer picks a preset (Standard =
// how DinkManager has always ranked, or USA Pickleball 15.B.4) or builds
// their own order. Saved straight away through onChange(tie_breakers),
// where null means Standard.
export default function TieBreakerFields({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const order = cleanTieBreakers(value);
  const preset = presetFor(value);
  const presetLabel = TIE_BREAKER_PRESETS.find((p) => p.key === preset)?.label || 'Custom';
  const unused = Object.keys(TIE_BREAKERS).filter((k) => !order.includes(k));

  const save = (next) => {
    const clean = cleanTieBreakers(next);
    onChange(presetFor(clean) === 'default' ? null : clean);
  };
  const move = (i, d) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    save(next);
  };

  // Folded by default: most organizers keep Standard, so show the whole rule
  // as numbered steps (nothing cut off) and only open the full editor when
  // they want to change it.
  if (!open) {
    const steps = ['Most matches won', ...order.map((k) => TIE_BREAKERS[k].label)];
    return (
      <div className="rounded-xl border border-ink-100 bg-white p-3.5">
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-semibold text-ink-500">Ranking rule</span>
            <span className="block text-sm font-bold text-ink-900">{presetLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className={`shrink-0 rounded-full border border-ink-200 bg-white px-3.5 py-1.5 text-xs font-bold text-ink-700 hover:border-ink-300 ${press}`}
          >
            Change
          </button>
        </div>
        <ol className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Ranking order">
          {steps.map((label, i) => (
            <li key={label} className="flex items-center gap-1.5 rounded-full bg-ink-50 py-1 pl-1 pr-2.5 text-[11px] font-semibold text-ink-700">
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold ${
                  i === 0 ? 'bg-ink-200 text-ink-600' : 'bg-brand-100 text-brand-700'
                }`}
              >
                {i + 1}
              </span>
              {label}
            </li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Tie-breaker preset">
        {TIE_BREAKER_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            role="radio"
            aria-checked={preset === p.key}
            onClick={() => save(p.order)}
            className={`rounded-full px-3 py-1.5 text-xs font-bold ${press} ${
              preset === p.key ? 'bg-ink-900 text-white' : 'border border-ink-200 bg-white text-ink-600 hover:border-ink-300'
            }`}
          >
            {p.label}
          </button>
        ))}
        {/* Lights up once the order below is changed by hand. */}
        <span
          role="radio"
          aria-checked={preset === 'custom'}
          aria-disabled="true"
          className={`rounded-full px-3 py-1.5 text-xs font-bold ${preset === 'custom' ? 'bg-ink-900 text-white' : 'border border-dashed border-ink-200 text-ink-400'}`}
        >
          Custom
        </span>
      </div>

      <ol className="flex flex-col gap-1.5">
        <li className="flex items-center gap-2.5 rounded-xl bg-ink-50 px-3 py-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink-200 text-[11px] font-extrabold text-ink-600">1</span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-bold text-ink-800">Most matches won</span>
            <span className="block text-[11px] text-ink-500">Always first.</span>
          </span>
          <Lock size={13} className="mr-1.5 shrink-0 text-ink-400" aria-label="Fixed" />
        </li>
        {order.map((k, i) => (
          <li key={k} className="flex items-center gap-2.5 rounded-xl border border-ink-100 bg-white px-3 py-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[11px] font-extrabold text-brand-700">{i + 2}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-bold text-ink-800">{TIE_BREAKERS[k].label}</span>
              <span className="block text-[11px] leading-snug text-ink-500">{TIE_BREAKERS[k].hint}</span>
            </span>
            <span className="flex shrink-0 items-center gap-0.5">
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-50 hover:text-ink-700 disabled:opacity-30" aria-label={`Move ${TIE_BREAKERS[k].label} up`}>
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                onClick={() => move(i, 1)}
                disabled={i === order.length - 1}
                className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-50 hover:text-ink-700 disabled:opacity-30"
                aria-label={`Move ${TIE_BREAKERS[k].label} down`}
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                onClick={() => save(order.filter((x) => x !== k))}
                disabled={order.length === 1}
                className="rounded-lg p-1.5 text-ink-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
                aria-label={`Remove ${TIE_BREAKERS[k].label}`}
              >
                <X size={14} />
              </button>
            </span>
          </li>
        ))}
      </ol>

      {unused.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {unused.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => save([...order, k])}
              className={`flex items-center gap-1 rounded-full border border-dashed border-ink-300 px-2.5 py-1 text-[11px] font-semibold text-ink-600 hover:border-brand-300 hover:text-brand-700 ${press}`}
            >
              <Plus size={11} /> {TIE_BREAKERS[k].label}
            </button>
          ))}
        </div>
      )}
      <button type="button" onClick={() => setOpen(false)} className="self-start rounded-full px-3 py-1.5 text-xs font-bold text-brand-700 hover:bg-brand-50">
        Done
      </button>
      <p className="flex items-start gap-1.5 text-[11px] leading-snug text-ink-500">
        <Scale size={12} className="mt-px shrink-0" />
        Applied in order to teams level on wins. Head-to-head ones only count games between the teams still tied. If teams are level on everything, they show as tied and you settle it (e.g. coin toss) before playoffs.
      </p>
    </div>
  );
}

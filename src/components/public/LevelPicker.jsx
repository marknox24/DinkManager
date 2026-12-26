import { Check } from 'lucide-react';
import { toneFor } from '../../utils/partnerLevels';

// "Your level" on the registration form of a doubles category with skill
// levels: one radio card per level (colour dot, name, the organizer's short
// description), lowest first. Required. A pair gets one picker per player,
// told apart by `label`.
export default function LevelPicker({ levels, value, onChange, error, label = 'Your level', hint = 'Your level helps the organizer pair partners fairly. They may adjust it.' }) {
  return (
    <fieldset className="flex flex-col gap-1.5" data-invalid={error ? 'true' : undefined}>
      <legend className={`mb-1.5 text-xs font-bold uppercase tracking-wide transition-colors duration-150 ${error ? 'text-rose-600' : 'text-ink-500'}`}>
        {label}{' '}
        <span aria-hidden="true" className="text-rose-500">
          *
        </span>
        <span className="sr-only">(required)</span>
      </legend>
      <div role="radiogroup" aria-label={label} className={`grid gap-2 ${levels.length > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
        {levels.map((l) => {
          const selected = value === l.name;
          const tone = toneFor(levels, l.name);
          return (
            <button
              key={l.name}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(l.name)}
              className={`press-scale flex min-h-14 ${l.note ? 'items-start' : 'items-center'} gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors duration-150 ${
                selected
                  ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-100'
                  : error
                    ? 'border-rose-300 bg-white hover:bg-ink-50'
                    : 'border-ink-200 bg-white hover:bg-ink-50'
              }`}
            >
              <span className={`${l.note ? 'mt-1' : ''} h-2.5 w-2.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-ink-900">{l.name}</span>
                {l.note && <span className="mt-0.5 block text-xs text-ink-500">{l.note}</span>}
              </span>
              <span
                className={`${l.note ? 'mt-0.5' : ''} flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${selected ? 'bg-brand-600 text-white' : 'ring-1 ring-ink-200'}`}
                aria-hidden="true"
              >
                {selected && <Check size={12} strokeWidth={3} />}
              </span>
            </button>
          );
        })}
      </div>
      {error ? (
        <p role="alert" className="text-[11px] font-semibold text-rose-600">
          {error}
        </p>
      ) : (
        hint && <p className="text-[11px] text-ink-400">{hint}</p>
      )}
    </fieldset>
  );
}

import { toneFor } from '../../utils/partnerLevels';

// One player's skill level as a row of buttons, for the organizer's Add
// player and Edit windows. `label` names the player for screen readers.
export default function LevelButtons({ levels, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {levels.map((l) => {
        const on = value === l.name;
        return (
          <button
            key={l.name}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(l.name)}
            className={`press-scale flex min-h-11 items-center gap-2 rounded-xl px-3.5 text-sm font-bold ring-1 ${
              on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-700 ring-ink-200 hover:bg-ink-50'
            }`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${toneFor(levels, l.name).dot} ${on ? 'ring-2 ring-white' : ''}`} aria-hidden="true" />
            {l.name}
          </button>
        );
      })}
    </div>
  );
}

import Select from '../ui/Select';
import { inputClass } from '../ui/FormField';
import { eligibleFor, seatLabels, tieSlot } from '../../utils/teamRoster';

// Who plays this match for one team: two dropdowns from the team's players,
// only the ones who fit the match (women for Women's, men for Men's, a man
// and a woman for Mixed). A player picked in one box isn't offered in the
// other. `value` is [name1, name2].
export default function LineupPicker({ slotKey, teamName, roster, value, onChange, idPrefix }) {
  const labels = seatLabels(slotKey);
  const pair = Array.isArray(value) ? value : ['', ''];
  const slot = tieSlot(slotKey);
  const options = [0, 1].map((seat) => eligibleFor(slotKey, seat, roster));
  const missing = [0, 1].some((seat) => options[seat].length === 0) || (slotKey !== 'mixed' && options[0].length < 2);
  const need = slotKey === 'mens' ? '2 men' : slotKey === 'womens' ? '2 women' : 'a man and a woman';

  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-xs font-bold text-ink-800">{teamName}</legend>
      {missing ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200">
          {teamName} doesn’t have {need} listed for {slot?.label || 'this match'}. Add players on the Registrations page, or start without names.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {[0, 1].map((seat) => {
            const other = pair[1 - seat];
            return (
              <Select
                key={seat}
                id={`${idPrefix}-${seat}`}
                aria-label={`${teamName}: ${labels[seat]}`}
                value={pair[seat] || ''}
                onChange={(e) => {
                  const next = [...pair];
                  next[seat] = e.target.value;
                  onChange(next);
                }}
                className={`${inputClass} ${pair[seat] ? '' : 'text-ink-400'}`}
              >
                <option value="">{labels[seat]}</option>
                {options[seat]
                  .filter((p) => p.name !== other)
                  .map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}


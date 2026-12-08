import { useState } from 'react';
import { Play } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { teamLabel } from '../../utils/match';
import { matchLevelLabel } from '../../data/playoffApi';
import UmpirePicker from './UmpirePicker';
import { TransferMatchNote } from './TransferBadge';

// Court and umpire are required before a match can go live — keeps every
// live match tied to a real court/official and never over the venue's
// configured court count. Both lists already exclude anything in use by
// another live match (courts already occupied, umpires already officiating).
// The umpire list marks a recommendation (see UmpirePicker) but picks
// nobody: the organizer may know who's on a break. `suggestedCourts` (the
// category's own courts, when it picked some) pre-selects the first free one
// and labels them; any free court can still be chosen. `bracketCourt` (one
// court per bracket) is this match's own court: pre-selected when free, and
// when it's busy the organizer is told and can pick any other free court.
export default function StartMatchModal({
  match,
  categoryName,
  availableCourts,
  suggestedCourts = null,
  bracketCourt = null,
  availableUmpires,
  workload,
  onStart,
  onClose,
}) {
  const { pushToast } = useToast();
  const ownCourtBusy = bracketCourt != null && !availableCourts.includes(bracketCourt);
  const [court, setCourt] = useState(() => {
    if (bracketCourt != null) return ownCourtBusy ? '' : String(bracketCourt);
    const first = suggestedCourts ? availableCourts.find((c) => suggestedCourts.includes(c)) : null;
    return first ? String(first) : '';
  });
  const [umpireName, setUmpireName] = useState('');
  const [starting, setStarting] = useState(false);

  const canStart = availableCourts.length > 0 && availableUmpires.length > 0;

  const handleStart = async () => {
    if (!court) {
      pushToast('Select a court', 'error');
      return;
    }
    if (!umpireName) {
      pushToast('Select an umpire', 'error');
      return;
    }
    // Another organizer can start a match with this umpire while the window
    // is open. The server only guards courts, so catch it here.
    if (!availableUmpires.some((u) => u.name === umpireName)) {
      pushToast(`${umpireName} just started another match. Pick another umpire.`, 'error');
      setUmpireName('');
      return;
    }
    setStarting(true);
    try {
      await onStart(match, { court: parseInt(court, 10), umpire_name: umpireName });
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Start match${match.match_code ? ` — ${match.match_code}` : ''}`} icon={Play} maxWidth="max-w-sm">
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-brand-600">
            {categoryName}: {matchLevelLabel(match)}
          </p>
          <p className="text-sm text-ink-600">
            <span className="font-semibold text-ink-800">{teamLabel(match.team_a)}</span>
            <span className="mx-1.5 text-ink-300">vs</span>
            <span className="font-semibold text-ink-800">{teamLabel(match.team_b)}</span>
          </p>
          <TransferMatchNote match={match} />
        </div>

        {availableCourts.length === 0 ? (
          <p className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-600">
            All courts are currently in use. Finish or cancel a live match to free one up.
          </p>
        ) : availableUmpires.length === 0 ? (
          <p className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-600">
            No umpires available. Add one from the Umpires page, or wait for one to free up from a live match.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {ownCourtBusy && (
              <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-800">
                Court {bracketCourt} (Bracket {match.bracket_letter}’s court) is in use. Pick another free court, or wait for it to free up.
              </p>
            )}
            <FormField label="Court">
              <Select value={court} onChange={(e) => setCourt(e.target.value)} className={inputClass} autoFocus>
                <option value="" disabled>
                  Select court
                </option>
                {availableCourts.map((c) => (
                  <option key={c} value={c}>
                    Court {c}
                    {c === bracketCourt
                      ? ` · Bracket ${match.bracket_letter}’s court`
                      : bracketCourt == null && suggestedCourts?.includes(c)
                        ? ` · ${categoryName || 'this category'}'s court`
                        : ''}
                  </option>
                ))}
              </Select>
            </FormField>
            <UmpirePicker umpires={availableUmpires} workload={workload} value={umpireName} onChange={setUmpireName} recommend />
          </div>
        )}

        <div className="mt-1 flex justify-end gap-2.5">
          <button onClick={onClose} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100">
            Cancel
          </button>
          <button
            onClick={handleStart}
            disabled={starting || !canStart}
            className="rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
          >
            {starting ? 'Starting…' : 'Start match'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

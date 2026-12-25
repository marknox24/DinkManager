import { useState } from 'react';
import { Play, Smartphone } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { teamLabel } from '../../utils/match';
import { matchLevelLabel } from '../../data/playoffApi';
import UmpirePicker from './UmpirePicker';
import { TransferMatchNote } from './TransferBadge';
import { AwayChip } from './UmpireBreakBits';
import { useNow } from '../../hooks/useNow';
import LineupPicker from '../teams/LineupPicker';
import { autoLineup, lineupNeeded, lineupProblem, tieSlot } from '../../utils/teamRoster';

// Umpires on a break don't appear in the picker; say who and for how long,
// so the organizer isn't left wondering where they went.
function AwayNote({ umpires }) {
  const now = useNow(1000);
  if (!umpires?.length) return null;
  return (
    <div className="rounded-xl bg-amber-50 px-3 py-2.5">
      <p className="text-xs font-semibold text-amber-900">On a break — can&rsquo;t be given a match until the break ends:</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {umpires.map((u) => (
          <span key={u.id} className="flex items-center gap-1 text-xs font-semibold text-ink-700">
            {u.name} <AwayChip away={u.away} now={now} size="xs" />
          </span>
        ))}
      </div>
    </div>
  );
}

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
  phoneUmpireIds = null,
  awayUmpires = [],
  rosters = null,
  onStart,
  onClose,
}) {
  const { pushToast } = useToast();
  // Team Event: who plays this match for each team, picked from the team's
  // players (filled in when only one pair is possible).
  const slotKey = match.tie_slot || null;
  const rosterA = rosters?.get(match.team_a_id) || [];
  const rosterB = rosters?.get(match.team_b_id) || [];
  const [lineupA, setLineupA] = useState(() => (Array.isArray(match.lineup_a) && match.lineup_a.length ? match.lineup_a : slotKey && autoLineup(slotKey, rosterA)) || ['', '']);
  const [lineupB, setLineupB] = useState(() => (Array.isArray(match.lineup_b) && match.lineup_b.length ? match.lineup_b : slotKey && autoLineup(slotKey, rosterB)) || ['', '']);
  const lineupError = (() => {
    if (!slotKey) return '';
    for (const [team, roster, lineup] of [
      [match.team_a, rosterA, lineupA],
      [match.team_b, rosterB, lineupB],
    ]) {
      if (!lineupNeeded(slotKey, roster)) continue;
      const problem = lineupProblem(slotKey, lineup, roster);
      if (problem) return `${team?.player1_name || 'Team'}: ${problem}`;
    }
    return '';
  })();
  const ownCourtBusy = bracketCourt != null && !availableCourts.includes(bracketCourt);
  const defaultCourt = () => {
    if (bracketCourt != null) return ownCourtBusy ? '' : String(bracketCourt);
    const first = suggestedCourts ? availableCourts.find((c) => suggestedCourts.includes(c)) : null;
    if (first) return String(first);
    // Only one court free: there's nothing to choose.
    return availableCourts.length === 1 ? String(availableCourts[0]) : '';
  };
  const [court, setCourt] = useState(defaultCourt);
  // Opened right after switching category, the bracket's court plan may land
  // a moment later: follow it until the organizer picks a court themselves.
  const [courtTouched, setCourtTouched] = useState(false);
  const [planCourt, setPlanCourt] = useState(bracketCourt);
  if (planCourt !== bracketCourt) {
    setPlanCourt(bracketCourt);
    if (!courtTouched) setCourt(defaultCourt());
  }
  const [umpireName, setUmpireName] = useState('');
  const [starting, setStarting] = useState(false);
  // Umpires with a phone link get the match on their phone by default.
  const [toPhone, setToPhone] = useState(true);
  const chosen = availableUmpires.find((u) => u.name === umpireName);
  const hasPhone = Boolean(chosen && phoneUmpireIds?.has(chosen.id));
  const sendToPhone = hasPhone && toPhone;

  const canStart = availableCourts.length > 0 && availableUmpires.length > 0;

  const handleStart = async () => {
    if (lineupError) {
      pushToast(lineupError, 'error');
      return;
    }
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
      await onStart(match, {
        court: parseInt(court, 10),
        umpire_name: umpireName,
        umpire_id: chosen?.id,
        toPhone: sendToPhone,
        ...(slotKey
          ? {
              lineup_a: lineupNeeded(slotKey, rosterA) ? lineupA : null,
              lineup_b: lineupNeeded(slotKey, rosterB) ? lineupB : null,
            }
          : {}),
      });
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={slotKey ? `Start ${tieSlot(slotKey)?.label} doubles` : `Start match${match.match_code ? ` — ${match.match_code}` : ''}`}
      icon={Play}
      maxWidth={slotKey ? 'max-w-md' : 'max-w-sm'}
    >
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-brand-600">
            {categoryName}: {matchLevelLabel(match)}
            {slotKey ? ` · ${match.match_code?.replace(/-[1-3]$/, '')}` : ''}
          </p>
          <p className="text-sm text-ink-600">
            <span className="font-semibold text-ink-800">{teamLabel(match.team_a)}</span>
            <span className="mx-1.5 text-ink-300">vs</span>
            <span className="font-semibold text-ink-800">{teamLabel(match.team_b)}</span>
          </p>
          <TransferMatchNote match={match} />
        </div>

        {slotKey && (
          <div className="flex flex-col gap-3 rounded-2xl border border-ink-100 bg-ink-50/50 p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-ink-500">Who plays · {tieSlot(slotKey)?.label}</p>
            <LineupPicker slotKey={slotKey} teamName={match.team_a?.player1_name || 'Team A'} roster={rosterA} value={lineupA} onChange={setLineupA} idPrefix="lineup-a" />
            <LineupPicker slotKey={slotKey} teamName={match.team_b?.player1_name || 'Team B'} roster={rosterB} value={lineupB} onChange={setLineupB} idPrefix="lineup-b" />
          </div>
        )}

        {availableCourts.length === 0 ? (
          <p className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-600">
            All courts are currently in use. Finish or cancel a live match to free one up.
          </p>
        ) : availableUmpires.length === 0 ? (
          <p className="rounded-xl bg-rose-50 px-3 py-2.5 text-xs font-semibold text-rose-600">
            No umpires available. Add one from the Umpires page, or wait for one to free up from a live match.
          </p>
        ) : null}
        {availableCourts.length > 0 && availableUmpires.length === 0 && <AwayNote umpires={awayUmpires} />}
        {availableCourts.length === 0 || availableUmpires.length === 0 ? null : (
          <div className="flex flex-col gap-4">
            {ownCourtBusy && (
              <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-xs font-semibold text-amber-800">
                Court {bracketCourt} (Bracket {match.bracket_letter}’s court) is in use. Pick another free court, or wait for it to free up.
              </p>
            )}
            <FormField label="Court">
              <Select
                value={court}
                onChange={(e) => {
                  setCourtTouched(true);
                  setCourt(e.target.value);
                }}
                className={inputClass}
                autoFocus={!slotKey}
              >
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
            <AwayNote umpires={awayUmpires} />
            {hasPhone && (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-brand-200 bg-brand-50/60 px-3 py-2.5">
                <input type="checkbox" checked={toPhone} onChange={(e) => setToPhone(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
                <span className="text-xs text-ink-700">
                  <b className="flex items-center gap-1 text-sm text-ink-900">
                    <Smartphone size={13} /> Send to {umpireName}'s phone
                  </b>
                  They score it on their phone; the winner signs and the result comes back here by itself.
                </span>
              </label>
            )}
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
            {starting ? (sendToPhone ? 'Sending…' : 'Starting…') : sendToPhone ? 'Send to phone' : 'Start match'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

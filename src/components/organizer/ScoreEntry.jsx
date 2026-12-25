import { Trophy } from 'lucide-react';
import { teamLabel } from '../../utils/match';
import { checkScores, cleanScore } from '../../utils/scoreEntry';
import { teamWithLineup } from '../../utils/teamRoster';

// One team's row: who they are, in large high-contrast type, with their own
// big score box right beside the name — so a score can't be typed against
// the wrong team. The leading-side row turns green once both scores are in.
function TeamRow({ side, name, value, onChange, leading, autoFocus }) {
  return (
    <label
      className={`flex items-center gap-3 rounded-2xl px-3.5 py-3 ring-1 transition-[background-color,box-shadow] duration-150 ease-out ${
        leading ? 'bg-emerald-50 ring-2 ring-emerald-500' : 'bg-white ring-ink-200'
      }`}
    >
      <span
        aria-hidden="true"
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-extrabold ${
          leading ? 'bg-emerald-600 text-white' : 'bg-ink-900 text-white'
        }`}
      >
        {side}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-base font-bold leading-snug text-ink-900">{name}</span>
        {leading && <span className="mt-0.5 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-emerald-700"><Trophy size={11} /> Winner</span>}
      </span>
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        maxLength={2}
        placeholder="–"
        value={value}
        onChange={(e) => onChange(cleanScore(e.target.value))}
        onFocus={(e) => e.target.select()}
        autoFocus={autoFocus}
        aria-label={`Score for ${name}`}
        className={`h-14 w-[4.5rem] shrink-0 rounded-xl border-2 bg-white text-center text-3xl font-extrabold tabular-nums text-ink-900 outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-300 focus:ring-4 ${
          leading ? 'border-emerald-500 focus:border-emerald-600 focus:ring-emerald-100' : 'border-ink-300 focus:border-brand-500 focus:ring-brand-100'
        }`}
      />
    </label>
  );
}

// Score entry for a finished match: a row per team, then a plain-language
// summary of what will be saved ("Winner: Ana & Ben, 11–7"), so a reversed
// score is caught before it's recorded.
export default function ScoreEntry({ match, scoreA, scoreB, onChangeA, onChangeB, autoFocus = true }) {
  // Team Event: the team plus who played ("Team Santos (Gio / Mo)").
  const nameA = match.tie_slot ? teamWithLineup(match.team_a?.player1_name, match.lineup_a) : teamLabel(match.team_a);
  const nameB = match.tie_slot ? teamWithLineup(match.team_b?.player1_name, match.lineup_b) : teamLabel(match.team_b);
  const { sA, sB, error } = checkScores(scoreA, scoreB);
  const bothIn = scoreA !== '' && scoreB !== '';
  const aLeads = !error && sA > sB;
  const bLeads = !error && sB > sA;

  return (
    <div className="flex flex-col gap-2">
      <TeamRow side="A" name={nameA} value={scoreA} onChange={onChangeA} leading={aLeads} autoFocus={autoFocus} />
      <TeamRow side="B" name={nameB} value={scoreB} onChange={onChangeB} leading={bLeads} />
      <p
        role="status"
        className={`rounded-xl px-3.5 py-2.5 text-sm ${
          !bothIn ? 'bg-ink-50 text-ink-500' : error ? 'bg-amber-50 font-semibold text-amber-800' : 'bg-emerald-50 text-emerald-900'
        }`}
      >
        {!bothIn ? (
          'Type each team’s score in the box next to their name.'
        ) : error ? (
          error
        ) : (
          <>
            Winner: <span className="font-extrabold">{aLeads ? nameA : nameB}</span>
            <span className="ml-1.5 font-mono font-bold tabular-nums">
              {Math.max(sA, sB)}–{Math.min(sA, sB)}
            </span>
          </>
        )}
      </p>
    </div>
  );
}

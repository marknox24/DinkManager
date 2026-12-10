import { Trophy } from 'lucide-react';
import { playerName } from '../../utils/liveScoring';
import { TEAM_STYLE } from './teamStyle';

const fmtPct = (v) => (v == null ? '—' : `${v}%`);
const frac = (b) => (b.played ? `${b.won}/${b.played}` : '');

// Serve-performance table, one column per team. Used live (expanded stats
// strip) and in the end-of-game summary.
export function StatsTable({ setup, stats, compact = false }) {
  const doubles = setup.type === 'doubles';
  const rows = [
    doubles
      ? { label: '1st server wins', hint: 'Rallies won while server 1 served', v: (t) => fmtPct(t.s1Pct), sub: (t) => frac(t.s1) }
      : { label: 'Serve wins', hint: 'Rallies won on own serve', v: (t) => fmtPct(t.s1Pct), sub: (t) => frac(t.s1) },
    doubles && { label: '2nd server wins', hint: 'Rallies won while server 2 served — a loss is a side-out', v: (t) => fmtPct(t.s2Pct), sub: (t) => frac(t.s2) },
    doubles && { label: '2nd server holds', hint: 'Turns where server 2 scored at least once', v: (t) => (t.s2Turns ? `${t.s2Holds}/${t.s2Turns}` : '—') },
    { label: 'Return wins', hint: 'Rallies won while receiving (stopped their serve)', v: (t) => fmtPct(t.receivePct), sub: (t) => frac(t.receive) },
    { label: 'Side-outs earned', hint: 'Service turns taken from the opponents', v: (t) => String(t.sideOuts) },
    !compact && { label: 'Points per service turn', v: (t) => (t.pointsPerTurn == null ? '—' : String(t.pointsPerTurn)) },
    !compact && doubles && { label: 'Opening turn (0-0-2)', hint: 'Kept apart so it doesn’t skew server-2 numbers', v: (t) => (t.opening.played ? `${t.opening.won}/${t.opening.played}` : '—') },
  ].filter(Boolean);

  return (
    <table className="w-full text-sm">
      <thead>
        <tr>
          <th className="py-1.5 text-left text-[11px] font-bold uppercase tracking-wide text-ink-400" />
          {['A', 'B'].map((team) => (
            <th key={team} className={`w-[28%] truncate py-1.5 text-right text-[11px] font-extrabold uppercase tracking-wide ${TEAM_STYLE[team].text}`}>
              <span className="block truncate">{setup.teams[team].name || `Team ${team}`}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} className="border-t border-ink-100">
            <td className="py-2 pr-2">
              <div className="font-semibold text-ink-800">{r.label}</div>
              {!compact && r.hint && <div className="text-[11px] leading-snug text-ink-400">{r.hint}</div>}
            </td>
            {['A', 'B'].map((team) => (
              <td key={team} className="py-2 text-right align-top tabular-nums">
                <div className="font-bold text-ink-900">{r.v(stats[team])}</div>
                {r.sub && r.sub(stats[team]) && <div className="text-[11px] text-ink-400">{r.sub(stats[team])}</div>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const OUTCOME_CHIP = {
  point: (r, setup) => ({ label: `${r.scoreAfter[r.servingTeam]}`, title: `Point to ${setup.teams[r.servingTeam].name}` }),
  to_second_server: () => ({ label: '→2', title: 'Server 1 lost — to server 2' }),
  side_out: () => ({ label: 'SO', title: 'Side-out' }),
};

// End-of-game summary: result, serve stats, rally timeline.
export default function ScoreSummary({ setup, state, stats, durationMs, actions }) {
  const w = state.winner;
  const minutes = durationMs ? Math.max(1, Math.round(durationMs / 60000)) : null;
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div className="rounded-2xl bg-ink-900 p-5 text-center text-white">
        {w && (
          <p className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wide text-amber-300">
            <Trophy size={14} /> {setup.teams[w].name} wins
          </p>
        )}
        <div className="mt-2 flex items-center justify-center gap-4">
          {['A', 'B'].map((team, i) => (
            <div key={team} className="flex items-center gap-4">
              {i === 1 && <span className="text-2xl font-bold text-white/40">–</span>}
              <div>
                <div className="text-5xl font-black tabular-nums">{state.score[team]}</div>
                <div className="mt-1 max-w-[8rem] truncate text-xs font-semibold text-white/70">{setup.teams[team].name}</div>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-white/50">
          {state.annotated.length} rallies{minutes ? ` · ${minutes} min` : ''} · game to {setup.target}
        </p>
      </div>

      <div className="rounded-2xl border border-ink-100 bg-white p-4">
        <h3 className="mb-1 text-sm font-extrabold text-ink-900">Serve performance</h3>
        <StatsTable setup={setup} stats={stats} />
      </div>

      <div className="rounded-2xl border border-ink-100 bg-white p-4">
        <h3 className="mb-2 text-sm font-extrabold text-ink-900">Rally by rally</h3>
        <div className="flex flex-wrap gap-1">
          {state.annotated.map((r, i) => {
            const chip = OUTCOME_CHIP[r.outcome](r, setup);
            const style = TEAM_STYLE[r.servingTeam];
            const tone =
              r.outcome === 'point' ? `${style.bg} text-white` : r.outcome === 'side_out' ? 'bg-ink-800 text-white' : 'bg-amber-100 text-amber-800';
            return (
              <span
                key={i}
                title={`${chip.title} · served by ${playerName(setup, r.servingTeam, r.serverPlayer)}${setup.type === 'doubles' ? ` (S${r.serverNumber})` : ''}`}
                className={`flex h-7 min-w-7 items-center justify-center rounded-md px-1 text-[11px] font-bold tabular-nums ${tone}`}
              >
                {chip.label}
              </span>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-ink-400">Number = point scored (team colour) · →2 = to second server · SO = side-out</p>
      </div>

      {actions}
    </div>
  );
}

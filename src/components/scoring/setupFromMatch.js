import { teamLabel, toTitleCase } from '../../utils/match';

// Scorer setup for a tournament match: team names and players from the
// match's teams, singles when neither team has a second player. `rules`
// ({target, timeouts}) are the organizer's category settings, if any.
export function setupFromMatch(match, rules = null) {
  const doubles = Boolean(match.team_a?.player2_name || match.team_b?.player2_name);
  const team = (t) => ({
    name: teamLabel(t),
    players: [toTitleCase(t?.player1_name || ''), toTitleCase(t?.player2_name || '')],
  });
  return {
    type: doubles ? 'doubles' : 'singles',
    target: rules?.target ?? 11,
    winBy: rules?.winBy ?? 1,
    timeouts: rules?.timeouts ?? 0,
    teams: { A: team(match.team_a), B: team(match.team_b) },
    firstServer: 'A',
    startRight: { A: 0, B: 0 },
  };
}

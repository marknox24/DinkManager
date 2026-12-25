import { teamLabel, toTitleCase } from '../../utils/match';

// Scorer setup for a tournament match: team names and players from the
// match's teams, singles when neither team has a second player. `rules`
// ({target, timeouts}) are the organizer's category settings, if any.
export function setupFromMatch(match, rules = null) {
  // A Team Event match (one of a tie's three) is always doubles: the team
  // name is the side, the players are the pair picked at Start match.
  const tieMatch = Boolean(match.tie_slot);
  const doubles = tieMatch || Boolean(match.team_a?.player2_name || match.team_b?.player2_name);
  const team = (t, lineup) => {
    if (!tieMatch) return { name: teamLabel(t), players: [toTitleCase(t?.player1_name || ''), toTitleCase(t?.player2_name || '')] };
    const names = Array.isArray(lineup) ? lineup : [];
    return { name: t?.player1_name || '', players: [toTitleCase(names[0] || 'Player 1'), toTitleCase(names[1] || 'Player 2')] };
  };
  return {
    type: doubles ? 'doubles' : 'singles',
    target: rules?.target ?? 11,
    winBy: rules?.winBy ?? 1,
    timeouts: rules?.timeouts ?? 0,
    teams: { A: team(match.team_a, match.lineup_a), B: team(match.team_b, match.lineup_b) },
    firstServer: 'A',
    startRight: { A: 0, B: 0 },
  };
}

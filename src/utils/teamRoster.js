// Team Event: a team signs up under a team name with 4 to 6 players, each a
// man or a woman. Every meeting of two teams (a "tie") is three doubles
// matches: Women's, Men's and Mixed. These helpers are the rules for the
// roster and for who may play which match; the same limits are checked in
// the database (roster_is_valid / update_team_roster in schema.sql).

export const TEAM_EVENT = 'Team Event';
// A Team Event plays its groups as meetings (Women's, Men's, Mixed); the
// semifinals and final come from Playoffs, best of 3.
export const TEAM_EVENT_FORMATS = ['Round Robin', 'Double Round Robin'];

export const TEAM_MIN = 4;
export const TEAM_MAX = 6;
export const NAME_MAX = 80;

export function isTeamEvent(category) {
  return (category?.match_type || '') === TEAM_EVENT;
}

// Players per team the organizer allows, 4 to 6 (default 6: 2 substitutes).
export function rosterMax(category) {
  const n = Number(category?.team_roster_max);
  return Number.isInteger(n) && n >= TEAM_MIN && n <= TEAM_MAX ? n : TEAM_MAX;
}

export const GENDERS = [
  { key: 'M', label: 'Man', short: 'M' },
  { key: 'F', label: 'Woman', short: 'W' },
];

export function genderShort(g) {
  return g === 'F' ? 'W' : g === 'M' ? 'M' : '';
}

// The four rows a new sign-up starts with: 2 men and 2 women.
export function starterRoster() {
  return [
    { name: '', gender: 'M' },
    { name: '', gender: 'M' },
    { name: '', gender: 'F' },
    { name: '', gender: 'F' },
  ];
}

// Trimmed rows with a name, in order. Rows without a name are dropped, so a
// half-filled sign-up saves only the players it names.
export function normalizeRoster(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => ({
      name: String(p?.name || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX),
      gender: p?.gender === 'F' ? 'F' : p?.gender === 'M' ? 'M' : '',
      ...(p?.shirt ? { shirt: String(p.shirt) } : {}),
    }))
    .filter((p) => p.name);
}

export function rosterCounts(roster) {
  const list = normalizeRoster(roster);
  return {
    total: list.length,
    men: list.filter((p) => p.gender === 'M').length,
    women: list.filter((p) => p.gender === 'F').length,
  };
}

// What stops this roster from being ready to play, in plain words. Empty
// when the team has at least 2 men and 2 women, no more than the max, every
// player marked man or woman, and no name twice.
export function rosterProblems(roster, max = TEAM_MAX) {
  const list = normalizeRoster(roster);
  const problems = [];
  const { men, women } = rosterCounts(list);
  if (list.some((p) => !p.gender)) problems.push('Mark every player as a man or a woman.');
  if (men < 2) problems.push(men === 1 ? 'Add 1 more man (2 needed).' : 'Add 2 men.');
  if (women < 2) problems.push(women === 1 ? 'Add 1 more woman (2 needed).' : 'Add 2 women.');
  if (list.length > max) problems.push(`A team can have at most ${max} players.`);
  const seen = new Set();
  for (const p of list) {
    const key = p.name.toLowerCase();
    if (seen.has(key)) {
      problems.push(`"${p.name}" is listed twice.`);
      break;
    }
    seen.add(key);
  }
  return problems;
}

// What the roster editor tells the person filling it in. Like
// rosterProblems, but a missing man or woman whose row is only still blank
// becomes a calm note ("Player 4 has no name yet…", later: true): blank
// players are allowed and can be added from the status link.
export function rosterHints(rows, max = TEAM_MAX) {
  const list = Array.isArray(rows) ? rows : [];
  const { men, women } = rosterCounts(list);
  const blanks = (gender) =>
    list.flatMap((r, i) => (!String(r?.name || '').trim() && r?.gender === gender ? [i < TEAM_MIN ? `Player ${i + 1}` : 'Substitute'] : []));
  const shortBy = { M: 2 - men, F: 2 - women };
  return rosterProblems(list, max).map((text) => {
    const gender = /^Add (1 more man|2 men)/.test(text) ? 'M' : /^Add (1 more woman|2 women)/.test(text) ? 'F' : null;
    const open = gender ? blanks(gender).slice(0, shortBy[gender]) : [];
    if (!gender || open.length < shortBy[gender]) return { text, later: false };
    return {
      text:
        open.length === 1
          ? `${open[0]} has no name yet. Type it now, or add it later from your status link.`
          : `${open.join(' and ')} have no names yet. Type them now, or add them later from your status link.`,
      later: true,
    };
  });
}

export function rosterReady(roster, max = TEAM_MAX) {
  return rosterProblems(roster, max).length === 0;
}

// Short note for lists: "Needs 2 men + 2 women" style, or '' when ready.
export function rosterShortfall(roster) {
  const { men, women } = rosterCounts(roster);
  const parts = [];
  if (men < 2) parts.push(`${2 - men} more ${2 - men === 1 ? 'man' : 'men'}`);
  if (women < 2) parts.push(`${2 - women} more ${2 - women === 1 ? 'woman' : 'women'}`);
  return parts.length ? `Needs ${parts.join(' + ')}` : '';
}

// "Ana Cruz (W), Ben Lim (M)" for downloads.
export function rosterText(roster) {
  return normalizeRoster(roster)
    .map((p) => `${p.name}${p.gender ? ` (${genderShort(p.gender)})` : ''}`)
    .join(', ');
}

// ---------------------------------------------------------------------------
// The three matches of a tie, and who may play them.
// ---------------------------------------------------------------------------
export const TIE_SLOTS = [
  { key: 'womens', label: 'Women’s', code: 'W', seats: ['F', 'F'] },
  { key: 'mens', label: 'Men’s', code: 'M', seats: ['M', 'M'] },
  { key: 'mixed', label: 'Mixed', code: 'X', seats: ['M', 'F'] },
];

export function tieSlot(key) {
  return TIE_SLOTS.find((s) => s.key === key) || null;
}

// Dropdown labels for the two places in a slot's pair.
export function seatLabels(slotKey) {
  return slotKey === 'mixed' ? ['Man', 'Woman'] : ['Player 1', 'Player 2'];
}

// Players who may take seat `seat` (0 or 1) in this slot.
export function eligibleFor(slotKey, seat, roster) {
  const slot = tieSlot(slotKey);
  if (!slot) return [];
  const gender = slot.seats[seat];
  return normalizeRoster(roster).filter((p) => p.gender === gender);
}

// The pair, filled in when there's only one possible: exactly 2 women for
// Women's, 2 men for Men's, or 1 man and 1 woman for Mixed. Otherwise null.
export function autoLineup(slotKey, roster) {
  const a = eligibleFor(slotKey, 0, roster);
  const b = eligibleFor(slotKey, 1, roster);
  if (slotKey === 'mixed') return a.length === 1 && b.length === 1 ? [a[0].name, b[0].name] : null;
  return a.length === 2 ? [a[0].name, a[1].name] : null;
}

// Whether a team has enough players for this match to pick a pair (Start
// match asks for one only then; a team without them may start unnamed).
export function lineupNeeded(slotKey, roster) {
  const a = eligibleFor(slotKey, 0, roster);
  const b = eligibleFor(slotKey, 1, roster);
  if (slotKey === 'mixed') return a.length > 0 && b.length > 0;
  return a.length >= 2;
}

// Why a picked pair can't play, or '' when it's fine.
export function lineupProblem(slotKey, lineup, roster) {
  const [p1, p2] = Array.isArray(lineup) ? lineup : [];
  if (!p1 || !p2) return 'Pick both players.';
  if (p1.toLowerCase() === p2.toLowerCase()) return 'Pick two different players.';
  const ok0 = eligibleFor(slotKey, 0, roster).some((p) => p.name === p1);
  const ok1 = eligibleFor(slotKey, 1, roster).some((p) => p.name === p2);
  if (!ok0 || !ok1) {
    if (slotKey === 'mixed') return 'Mixed needs one man and one woman.';
    return slotKey === 'mens' ? 'Men’s needs two men.' : 'Women’s needs two women.';
  }
  return '';
}

// "Team Rivera (Ana / Bea)" or just the team name before the pair is set.
export function teamWithLineup(teamName, lineup) {
  const names = (Array.isArray(lineup) ? lineup : []).filter(Boolean);
  return names.length ? `${teamName} (${names.join(' / ')})` : teamName;
}

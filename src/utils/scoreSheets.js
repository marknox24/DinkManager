import { matchLevelLabel } from './playoffLadder.js';

// The banner printed above a score sheet when a new group starts. Normally a
// new round ("Round 2"). With one court per bracket the sheets are stacked
// court by court, so the banner also names the court and bracket
// ("Court 1 · Bracket A · Round 2") — each court's umpire takes their own
// stack. `prev` is the sheet before it (undefined for the first).
export function sheetBanner(m, prev) {
  const level = matchLevelLabel(m);
  if (m.sheet_group) {
    return !prev || prev.sheet_group !== m.sheet_group || prev.round_number !== m.round_number ? `${m.sheet_group} · ${level}` : null;
  }
  return !prev || m.round_number !== prev.round_number ? level : null;
}

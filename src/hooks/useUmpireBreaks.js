import { useCallback, useEffect, useState } from 'react';
import { listUmpireAway, listUmpireBreaks } from '../data/umpirePhoneApi';
import { breakTotals } from '../utils/umpirePhone';

const POLL_MS = 15000;

// umpires row → the same shape the phone gets ({reason, note, since, …}).
const toAway = (r) => ({ id: r.id, reason: r.away_reason, note: r.away_note, since: r.away_since, planned_minutes: r.away_planned_minutes, set_by: r.away_set_by });

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

// Who is on a break right now (BRB / CR / Break …), checked every 15 s while
// the page is visible, because umpires start and end breaks on their phones.
// With `withLog`, also today's breaks per umpire ({count, seconds}).
export function useUmpireBreaks(eventId, { withLog = false } = {}) {
  const [awayById, setAwayById] = useState(() => new Map());
  const [log, setLog] = useState([]);

  const refresh = useCallback(async () => {
    if (!eventId) return;
    try {
      const [rows, breaks] = await Promise.all([listUmpireAway(eventId), withLog ? listUmpireBreaks(eventId, startOfToday()) : Promise.resolve(null)]);
      setAwayById(new Map(rows.filter((r) => r.away_since).map((r) => [r.id, toAway(r)])));
      if (breaks) setLog(breaks);
    } catch {
      /* offline: keep what we have */
    }
  }, [eventId, withLog]);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const id = setInterval(() => document.visibilityState === 'visible' && refresh(), POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  // Called with the row an organizer action returned, so the screen updates
  // before the next check.
  const applyRow = useCallback((row) => {
    setAwayById((prev) => {
      const next = new Map(prev);
      if (row?.away_since) next.set(row.id, toAway(row));
      else if (row) next.delete(row.id);
      return next;
    });
  }, []);

  return { awayById, log, totalsFor: (now) => breakTotals(log, now), refresh, applyRow };
}

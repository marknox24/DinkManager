import { useEffect, useRef } from 'react';
import { listMatchChangeRows } from '../data/bracketsApi';
import { isOnline } from '../lib/connectivity';
import { changedMatchScopes, matchChangeSignatures } from '../utils/organizerSync';

const CHECK_MS = 10000;

// Keeps an organizer's screen in step with the other organizers at the same
// event. Every 10 seconds (with some jitter, and not while the tab is hidden)
// one cheap read fingerprints the event's matches, and onChange only runs when
// the fingerprint moved, so an idle screen costs one query per check rather
// than a full reload. `paused` is for while this device has its own writes
// queued: reloading then would overwrite them with the older server state.
// onChange gets the rows just read, so anything they cover (umpire counts,
// who's on court) can be worked out from them without another query, and
// what moved: { categories: Set of category ids, live: boolean }. With many
// courts running, most changes are in a category this screen isn't showing,
// so a page reloads only the views a change touched.
// onRows (optional) gets the rows of every check, the first one included —
// for catch-up work that must also see what happened before the page opened.
export function useOrganizerLiveSync({ categoryIds, paused, onChange, onRows }) {
  const onChangeRef = useRef(onChange);
  const onRowsRef = useRef(onRows);
  const pausedRef = useRef(paused);
  useEffect(() => {
    onChangeRef.current = onChange;
    onRowsRef.current = onRows;
    pausedRef.current = paused;
  });
  const idsKey = categoryIds.join(',');

  useEffect(() => {
    if (!idsKey) return undefined;
    const ids = idsKey.split(',');
    let cancelled = false;
    let inFlight = false;
    let last = null;

    const check = async () => {
      if (inFlight || pausedRef.current || !isOnline() || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const rows = await listMatchChangeRows(ids);
        const next = matchChangeSignatures(rows);
        const changed = last ? changedMatchScopes(last, next) : null;
        last = next;
        if (!cancelled) onRowsRef.current?.(rows);
        if (changed && !cancelled) await onChangeRef.current(rows, changed);
      } catch {
        // A missed check is harmless: the next one catches up.
      } finally {
        inFlight = false;
      }
    };

    check();
    const intervalId = setInterval(check, Math.round(CHECK_MS * (0.85 + Math.random() * 0.3)));
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', check);
    };
  }, [idsKey]);
}

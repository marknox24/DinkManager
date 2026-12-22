import { useEffect } from 'react';
import { ensureCoverThumb } from '../data/eventsApi';

const DONE_KEY = 'dm:cover-thumb-done';

function readDone() {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(DONE_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

// Makes the small card copy for any of these posters that doesn't have one
// yet (posters saved before small copies existed). Runs in the background
// on the organizer's dashboard, one poster at a time, and checks each poster
// once per browser session.
export function useCoverThumbBackfill(paths) {
  const key = (paths || []).filter(Boolean).join('|');
  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    const run = async () => {
      const done = readDone();
      for (const path of key.split('|')) {
        if (cancelled) return;
        if (done.has(path)) continue;
        const ok = await ensureCoverThumb(path).catch(() => false);
        if (ok) {
          done.add(path);
          try {
            sessionStorage.setItem(DONE_KEY, JSON.stringify([...done]));
          } catch {
            // Private mode: it just checks again next time.
          }
        }
      }
    };
    // Let the dashboard finish loading first.
    const t = setTimeout(run, 2500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [key]);
}

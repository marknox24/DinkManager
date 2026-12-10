import { useCallback, useEffect, useMemo, useState } from 'react';
import { replay, serveStats, spokenCall } from '../../utils/liveScoring';
import { announceNow } from './useAnnouncer';
import { lockLandscape } from './useLandscape';

// Holds one live game (setup + rally log) in localStorage under `storageKey`,
// so a reload, a closed tab or a dead battery mid-game resumes exactly where
// it stopped. Nothing here touches the network.
function read(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function useLiveScore(storageKey) {
  const [game, setGame] = useState(() => read(storageKey));

  useEffect(() => {
    try {
      if (game) localStorage.setItem(storageKey, JSON.stringify(game));
      else localStorage.removeItem(storageKey);
    } catch {
      /* storage full or blocked: keep playing in memory */
    }
  }, [storageKey, game]);

  // Called from the Start tap, which is what lets the phone go fullscreen /
  // landscape and speak the opening call.
  const start = useCallback((setup) => {
    lockLandscape();
    announceNow(spokenCall(replay(setup, []), setup));
    setGame({ setup, rallies: [], startedAt: Date.now() });
  }, []);
  const rally = useCallback(
    (winner) =>
      setGame((g) => {
        if (!g || replay(g.setup, g.rallies).gameOver) return g;
        return { ...g, rallies: [...g.rallies, { winner, at: Date.now() }] };
      }),
    []
  );
  // Umpire actions. Point / Fault are rallies won by the serving / receiving
  // team, so the receiving team can never be scored directly.
  const log = useCallback(
    (entry) =>
      setGame((g) => {
        if (!g) return g;
        const st = replay(g.setup, g.rallies);
        if (st.gameOver) return g;
        if (entry.type === 'timeout' && st.timeoutsLeft[entry.team] <= 0) return g;
        const e = entry.type === 'point' ? { winner: st.servingTeam } : entry.type === 'fault' ? { winner: st.receivingTeam } : entry;
        return { ...g, rallies: [...g.rallies, { ...e, at: Date.now() }] };
      }),
    []
  );
  const point = useCallback(() => log({ type: 'point' }), [log]);
  const fault = useCallback(() => log({ type: 'fault' }), [log]);
  const timeout = useCallback((team) => log({ type: 'timeout', team }), [log]);
  const switchEnds = useCallback(() => log({ type: 'switch_ends' }), [log]);
  const sideOut = useCallback(() => log({ type: 'side_out' }), [log]);
  const setServer = useCallback((player) => log({ type: 'set_server', player }), [log]);
  const stack = useCallback((team, right) => log({ type: 'stack', team, right }), [log]);
  const undo = useCallback(() => setGame((g) => (g && g.rallies.length ? { ...g, rallies: g.rallies.slice(0, -1) } : g)), []);
  // Clears storage right away too: callers often close the scorer in the same
  // tick, unmounting it before the effect above could remove the key.
  const reset = useCallback(() => {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
    setGame(null);
  }, [storageKey]);
  const editSetup = useCallback((setup) => setGame((g) => (g ? { ...g, setup } : g)), []);

  const state = useMemo(() => (game ? replay(game.setup, game.rallies) : null), [game]);
  const stats = useMemo(() => (state ? serveStats(state.annotated) : null), [state]);

  return { game, state, stats, start, rally, point, fault, timeout, switchEnds, sideOut, setServer, stack, undo, reset, editSetup };
}

// Keeps the screen awake while scoring (courtside phones dim fast). Silently
// does nothing where the Screen Wake Lock API isn't available.
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        lock = await navigator.wakeLock.request('screen');
        if (cancelled) lock.release();
      } catch {
        /* denied or unsupported */
      }
    };
    const onVisible = () => document.visibilityState === 'visible' && acquire();
    acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      lock?.release?.().catch(() => {});
    };
  }, [active]);
}

// One rally log per tournament match, on the scoring device.
export const matchScoreKey = (matchId) => `dm:live-score:${matchId}`;
export const hasLiveScore = (matchId) => {
  try {
    return Boolean(localStorage.getItem(matchScoreKey(matchId)));
  } catch {
    return false;
  }
};

const HISTORY_KEY = 'dm:scorer-history';

export function readHistory() {
  return read(HISTORY_KEY) || [];
}

export function saveToHistory(entry) {
  try {
    const next = [entry, ...readHistory()].slice(0, 50);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    return next;
  } catch {
    return readHistory();
  }
}

export function removeFromHistory(id) {
  const next = readHistory().filter((h) => h.id !== id);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { umpirePushLive } from '../../data/umpirePhoneApi';
import { liveSnapshot, snapshotKey } from '../../utils/umpirePhone';

const MIN_GAP_MS = 2000; // at most one push every 2 s per phone
const RETRY_MS = 4000;

// Sends the phone's live score to the server for the organizer's court card
// and the TV screen. Only the latest score matters, so rapid rallies collapse
// into one push every 2 s, and an offline phone just keeps the newest one and
// retries. status: 'synced' | 'sending' | 'offline'.
export function useLivePush({ session, matchId, state, target, onClosed, onSignedOut, paused = false }) {
  const [status, setStatus] = useState('sending');
  const latest = useRef(null);
  const sentKey = useRef(null);
  const lastSentAt = useRef(0);
  const inFlight = useRef(false);
  const timer = useRef(null);
  const handlers = useRef({ onClosed, onSignedOut });
  // Gone (the result was submitted, the match closed): an answer still on
  // its way must not act — its "match closed" is just the result landing.
  const stopped = useRef(false);
  // paused: the result is being submitted — the match is about to close on
  // purpose, so pushes stop and their answers are ignored.
  const pausedRef = useRef(paused);
  useEffect(() => {
    handlers.current = { onClosed, onSignedOut };
    pausedRef.current = paused;
  }, [onClosed, onSignedOut, paused]);

  const key = state ? snapshotKey(liveSnapshot(state, 0)) : '';

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const snap = latest.current;
    if (stopped.current || pausedRef.current || !snap || inFlight.current || snapshotKey(snap) === sentKey.current) return;
    const wait = lastSentAt.current + MIN_GAP_MS - Date.now();
    if (wait > 0) {
      timer.current = setTimeout(flush, wait);
      return;
    }
    inFlight.current = true;
    lastSentAt.current = Date.now();
    try {
      const res = await umpirePushLive(session, matchId, snap);
      if (stopped.current || pausedRef.current) return;
      if (res?.error === 'signed_out') {
        handlers.current.onSignedOut?.();
        return;
      }
      if (res?.closed) {
        handlers.current.onClosed?.();
        return;
      }
      sentKey.current = snapshotKey(snap);
      if (snapshotKey(latest.current) === sentKey.current) setStatus('synced');
      else timer.current = setTimeout(flush, MIN_GAP_MS);
    } catch {
      if (stopped.current) return;
      setStatus('offline');
      timer.current = setTimeout(flush, RETRY_MS);
    } finally {
      inFlight.current = false;
    }
  }, [session, matchId]);

  useEffect(() => {
    if (!state || !key || key === sentKey.current) return;
    latest.current = liveSnapshot(state, Date.now(), target);
    setStatus((s) => (s === 'offline' ? s : 'sending'));
    flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is what matters, not every new `state` object
  }, [key, flush]);

  useEffect(() => {
    const onOnline = () => flush();
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      clearTimeout(timer.current);
    };
  }, [flush]);

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  return status;
}

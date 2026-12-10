import { useCallback, useEffect, useRef, useState } from 'react';
import { umpireCloseRequest, umpireRequestHelp } from '../../data/umpirePhoneApi';
import { helpQueueKey, isOfflineError } from '../../utils/umpirePhone';

const RETRY_MS = 5000;
// The server ignores start times older than this, so a call stuck longer is dropped.
const MAX_AGE_MS = 30 * 60 * 1000;

// Did the server itself refuse it (a database error with a code)? Anything
// else — no signal, a timeout, a 502/503 while the server is busy — is worth
// trying again.
const refused = (e) => Boolean(e?.code) && !isOfflineError(e);

const load = (token) => {
  try {
    return JSON.parse(localStorage.getItem(helpQueueKey(token)) || '[]');
  } catch {
    return [];
  }
};

// Help calls and medical timeouts that keep working with no signal. A call
// that can't reach the server is kept on the phone (and survives a reload):
// a medical countdown starts at once, and everything is sent, in order and
// with the time it really started, as soon as the signal is back.
//   request(kind, { topic, team, team_name, note, minutes }) → { ok, queued?, request?, error? }
//   close(req) → { ok, queued? }
export function useHelpQueue({ token, session, skewMs, onSent }) {
  const [queue, setQueue] = useState(() => load(token));
  const queueRef = useRef(queue);
  const flushing = useRef(false);
  const onSentRef = useRef(onSent);
  useEffect(() => {
    onSentRef.current = onSent;
  }, [onSent]);

  const save = useCallback(
    (next) => {
      queueRef.current = next;
      setQueue(next);
      try {
        localStorage.setItem(helpQueueKey(token), JSON.stringify(next));
      } catch {
        /* storage full: the queue still lives in memory */
      }
    },
    [token]
  );

  const flush = useCallback(async () => {
    if (flushing.current || !session || !queueRef.current.length) return;
    flushing.current = true;
    try {
      while (queueRef.current.length) {
        const item = queueRef.current[0];
        if (item.op === 'open' && Date.now() - item.queued_at > MAX_AGE_MS) {
          save(queueRef.current.slice(1));
          continue;
        }
        let res = null;
        if (item.op === 'open') {
          res = await umpireRequestHelp(session, item.kind, {
            topic: item.topic,
            team: item.team,
            note: item.note,
            startedAt: new Date(item.started_at).toISOString(),
          });
          // Ended while still offline: record it, then end it.
          if (res?.ok && item.closed && res.request?.id) await umpireCloseRequest(session, res.request.id);
        } else {
          res = await umpireCloseRequest(session, item.id);
        }
        // Sent, or the server said no (e.g. the match already ended): either
        // way it's done; only a lost connection keeps it queued.
        save(queueRef.current.slice(1));
        onSentRef.current?.(res);
      }
    } catch (e) {
      if (refused(e)) save(queueRef.current.slice(1));
    } finally {
      flushing.current = false;
    }
  }, [session, save]);

  useEffect(() => {
    if (!queue.length) return undefined;
    const first = setTimeout(flush, 0);
    const id = setInterval(flush, RETRY_MS);
    window.addEventListener('online', flush);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      window.removeEventListener('online', flush);
    };
  }, [queue.length, flush]);

  const request = useCallback(
    async (kind, opts = {}) => {
      try {
        const res = await umpireRequestHelp(session, kind, opts);
        return res?.ok ? { ok: true, request: res.request, res } : { ok: false, error: res?.message || "Couldn't send. Try again." };
      } catch (e) {
        if (refused(e)) return { ok: false, error: "Couldn't send. Try again." };
        // One open call of each kind, as on the server.
        const already = queueRef.current.find((q) => q.op === 'open' && q.kind === kind && !q.closed);
        if (!already) {
          save([
            ...queueRef.current,
            {
              op: 'open',
              lid: `local-${Date.now()}`,
              kind,
              topic: opts.topic ?? null,
              team: opts.team ?? null,
              team_name: opts.team_name ?? null,
              note: opts.note || null,
              minutes: opts.minutes ?? null,
              started_at: Date.now() + (skewMs || 0),
              queued_at: Date.now(),
              closed: false,
            },
          ]);
        }
        return { ok: true, queued: true };
      }
    },
    [session, skewMs, save]
  );

  const close = useCallback(
    async (req) => {
      if (req.queued) {
        save(queueRef.current.map((q) => (q.op === 'open' && q.lid === req.id ? { ...q, closed: true } : q)));
        return { ok: true, queued: true };
      }
      try {
        await umpireCloseRequest(session, req.id);
        return { ok: true };
      } catch (e) {
        if (refused(e)) return { ok: false };
        save([...queueRef.current, { op: 'close', id: req.id }]);
        return { ok: true, queued: true };
      }
    },
    [session, save]
  );

  return { queue, request, close };
}

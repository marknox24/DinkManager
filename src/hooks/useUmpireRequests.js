import { useCallback, useEffect, useRef, useState } from 'react';
import { listUmpireRequests, notifyOnDeck, setAutoAssignUmpires } from '../data/umpirePhoneApi';
import { onDeckKey, onDeckTitle, requestTitle, unseenOnDeck, unseenRequests } from '../utils/umpirePhone';

const POLL_MS = 8000;
// Events that haven't set up any umpire phone: just notice when one is added.
const IDLE_POLL_MS = 60000;

// Two short beeps through Web Audio (no sound file to load).
function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((t) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t);
      o.stop(ctx.currentTime + t + 0.22);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {
    /* no audio */
  }
}

function notifyHidden(title, body, tag) {
  if (document.visibilityState !== 'visible' && 'Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body, tag });
  }
}

// Help calls, medical timeouts and auto-assign line-ups from umpire phones,
// checked every 8 s on any event page. New ones chime, and show a system
// notification when this tab is in the background and notifications are
// allowed. Also sends each line-up's phone notification ("You're up next",
// then "New match") — the server hands each one to a single screen. Stops for
// people who aren't allowed to see them.
export function useUmpireRequests(eventId, { enabled = true } = {}) {
  const [requests, setRequests] = useState([]);
  const [onDeck, setOnDeck] = useState([]);
  const [phones, setPhones] = useState([]);
  const [autoAssign, setAutoAssignState] = useState(false);
  const [skewMs, setSkewMs] = useState(0);
  const [active, setActive] = useState(false); // the event has umpire phone links
  const seen = useRef(null); // ids already alerted (null until the first load)
  const seenDeck = useRef(null);
  const pushed = useRef(new Set()); // line-up pushes this screen already asked for
  const denied = useRef(false);

  const refresh = useCallback(async () => {
    if (!eventId || !enabled || denied.current) return;
    try {
      const res = await listUmpireRequests(eventId);
      const rows = res?.requests || [];
      const deck = res?.on_deck || [];
      if (res?.server_now) setSkewMs(Date.parse(res.server_now) - Date.now());
      const fresh = seen.current ? unseenRequests(rows, seen.current) : [];
      seen.current = new Set([...(seen.current || []), ...rows.map((r) => r.id)]);
      const freshDeck = seenDeck.current ? unseenOnDeck(deck, seenDeck.current) : [];
      seenDeck.current = new Set([...(seenDeck.current || []), ...deck.map(onDeckKey)]);
      if (fresh.length || freshDeck.length) chime();
      fresh.forEach((r) => notifyHidden(r.kind === 'medical' ? 'Medical timeout' : `${r.umpire_name} needs help`, requestTitle(r), r.id));
      freshDeck.forEach((d) => notifyHidden('Next umpire', `${onDeckTitle(d)} — ${d.team_a_name} vs ${d.team_b_name}`, onDeckKey(d)));
      for (const d of deck) {
        const due = (d.status === 'waiting' && !d.pushed_at) || (d.status === 'sent' && !d.sent_pushed_at);
        const key = onDeckKey(d);
        if (due && !pushed.current.has(key)) {
          pushed.current.add(key);
          notifyOnDeck(d.id);
        }
      }
      setRequests(rows);
      setOnDeck(deck);
      setPhones(res?.phones || []);
      setAutoAssignState(Boolean(res?.auto_assign));
      setActive(res?.active !== false);
    } catch (e) {
      if (/not authorized/i.test(e?.message || '')) denied.current = true;
    }
  }, [eventId, enabled]);

  useEffect(() => {
    if (!active) return undefined;
    // Keep checking in the background too, so a hidden tab can still notify.
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [refresh, active]);

  // First check, then — while the event has no phones — once a minute, and
  // only while this tab is in front.
  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const id = setInterval(() => !active && document.visibilityState === 'visible' && refresh(), IDLE_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [refresh, active]);

  // The event's auto-assign switch; turning it off drops pending line-ups.
  const setAutoAssign = useCallback(
    async (on) => {
      const value = await setAutoAssignUmpires(eventId, on);
      setAutoAssignState(Boolean(value));
      await refresh();
      return value;
    },
    [eventId, refresh]
  );

  return { requests, onDeck, phones, autoAssign, skewMs, enabled, refresh, setAutoAssign };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { listUmpireRequests, setAutoAssignUmpires, setUmpireReminderMinutes } from '../data/umpirePhoneApi';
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
// allowed. Also brings each phone match's alert status and the umpires'
// alert devices (the phones' own notifications are sent by the server).
// Stops for people who aren't allowed to see them.
export function useUmpireRequests(eventId, { enabled = true } = {}) {
  const [requests, setRequests] = useState([]);
  const [onDeck, setOnDeck] = useState([]);
  const [phones, setPhones] = useState([]);
  const [autoAssign, setAutoAssignState] = useState(false);
  const [reminderMinutes, setReminderMinutesState] = useState(10);
  const [devices, setDevices] = useState([]);
  const [skewMs, setSkewMs] = useState(0);
  const [active, setActive] = useState(false); // the event has umpire phone links
  const seen = useRef(null); // ids already alerted (null until the first load)
  const seenDeck = useRef(null);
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
      setRequests(rows);
      setOnDeck(deck);
      setPhones(res?.phones || []);
      setAutoAssignState(Boolean(res?.auto_assign));
      if (typeof res?.reminder_minutes === 'number') setReminderMinutesState(res.reminder_minutes);
      setDevices(res?.devices || []);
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

  // "Remind until seen": 0 (first alert only), 5, 10 or 15 minutes.
  const setReminderMinutes = useCallback(
    async (minutes) => {
      const value = await setUmpireReminderMinutes(eventId, minutes);
      setReminderMinutesState(value);
      return value;
    },
    [eventId]
  );

  return { requests, onDeck, phones, devices, autoAssign, reminderMinutes, skewMs, enabled, refresh, setAutoAssign, setReminderMinutes };
}

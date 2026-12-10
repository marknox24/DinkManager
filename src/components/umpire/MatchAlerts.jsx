import { useCallback, useEffect, useState } from 'react';
import { BellRing, CheckCircle2, Loader2, Share, SquarePlus } from 'lucide-react';
import { umpireSavePush } from '../../data/umpirePhoneApi';
import { alertsState, base64UrlToBytes } from '../../utils/umpirePhone';

const VAPID = import.meta.env.VITE_VAPID_PUBLIC_KEY;

const isIos = () =>
  !/Android/i.test(navigator.userAgent) && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => Boolean(VAPID) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  // The app registers its service worker on load; give it a moment.
  return Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('no service worker')), 6000))]);
}

async function currentSubscription() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? await reg.pushManager.getSubscription() : null;
  } catch {
    return null;
  }
}

// "Turn on match alerts" on the umpire's waiting screen: a phone notification
// when the organizer sends a match, so the umpire can use other apps between
// games. On iPhone that first needs the page on the Home Screen.
export default function MatchAlerts({ session }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const refresh = useCallback(async () => {
    const supported = pushSupported();
    const sub = supported ? await currentSubscription() : null;
    const next = alertsState({
      ios: isIos(),
      standalone: isStandalone(),
      pushSupported: supported,
      permission: supported ? Notification.permission : 'default',
      subscribed: Boolean(sub),
    });
    // Keep the server's copy current (a browser can rotate it).
    if (next === 'on' && sub) umpireSavePush(session, sub.toJSON()).catch(() => {});
    setState(next);
  }, [session]);

  useEffect(() => {
    const t = setTimeout(refresh, 0);
    return () => clearTimeout(t);
  }, [refresh]);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const reg = await registration();
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(VAPID) }));
      const res = await umpireSavePush(session, sub.toJSON());
      if (!res?.ok) throw new Error(res?.error || 'save failed');
      setState('on');
    } catch {
      setError("Couldn't turn alerts on on this phone. Keep this page open instead — new matches still appear here.");
    } finally {
      setBusy(false);
    }
  };

  if (!state || state === 'unsupported') return null;

  if (state === 'on') {
    return (
      <p className="mt-4 flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-300">
        <CheckCircle2 size={14} /> Match alerts on — you can use other apps between games
      </p>
    );
  }

  return (
    <div className="mt-4 rounded-2xl border border-[#e4f14a]/30 bg-[#e4f14a]/[0.07] p-4 text-left">
      <p className="flex items-center gap-2 text-sm font-extrabold text-white">
        <BellRing size={16} className="text-[#e4f14a]" /> Get an alert for each new match
      </p>
      {state === 'home-screen' ? (
        <>
          <p className="mt-1 text-xs text-white/65">On iPhone, alerts work once this page is on your Home Screen (one time only):</p>
          <ol className="mt-2 flex flex-col gap-1.5 text-xs text-white/85">
            <li>
              <b>1.</b> Tap <Share size={13} className="-mt-0.5 inline align-middle text-sky-300" /> <b>Share</b> at the bottom of Safari
            </li>
            <li>
              <b>2.</b> Tap <SquarePlus size={13} className="-mt-0.5 inline align-middle" /> <b>Add to Home Screen</b>, then <b>Add</b>
            </li>
            <li>
              <b>3.</b> Open <b>Umpire</b> from your Home Screen, enter the PIN again, and tap <b>Turn on alerts</b>
            </li>
          </ol>
        </>
      ) : state === 'blocked' ? (
        <p className="mt-1 text-xs text-white/65">Notifications are blocked for this site. Allow them in the phone's settings for your browser, then come back here.</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-white/65">Then you can use other apps between games — your phone buzzes when the organizer sends you a match.</p>
          <button
            type="button"
            onClick={turnOn}
            disabled={busy}
            className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#e4f14a] px-4 text-sm font-extrabold text-ink-900 transition-transform duration-150 ease-out active:scale-[0.97] disabled:opacity-60"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <BellRing size={16} />} Turn on alerts
          </button>
        </>
      )}
      {error && <p className="mt-2 text-xs font-semibold text-amber-200">{error}</p>}
    </div>
  );
}

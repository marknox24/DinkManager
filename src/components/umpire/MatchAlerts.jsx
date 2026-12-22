import { useCallback, useEffect, useState } from 'react';
import { BellRing, Loader2, Send, Share, SquarePlus } from 'lucide-react';
import { fetchPushPublicKey, umpireForgetPush, umpireSavePush, umpireTestPush } from '../../data/umpirePhoneApi';
import { alertsState, base64UrlToBytes, deviceLabel } from '../../utils/umpirePhone';

const isIos = () =>
  !/Android/i.test(navigator.userAgent) && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const browserCanPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const thisDevice = () => deviceLabel(navigator.userAgent, { standalone: isStandalone(), maxTouchPoints: navigator.maxTouchPoints || 0 });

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

const sameKey = (sub, keyBytes) => {
  const raw = sub?.options?.applicationServerKey;
  if (!raw || !keyBytes) return true; // can't tell: keep it
  const a = new Uint8Array(raw);
  return a.length === keyBytes.length && a.every((v, i) => v === keyBytes[i]);
};

// A subscription made for this server's key (an old one made with another
// key is replaced, or alerts would silently never arrive).
async function subscribe(reg, key) {
  const keyBytes = base64UrlToBytes(key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, keyBytes)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes });
}

// Signing out: stop this umpire's alerts reaching this phone. Best effort —
// never holds up the sign-out.
export async function forgetPushAlerts(session) {
  if (!session || !browserCanPush()) return;
  const sub = await currentSubscription();
  if (sub?.endpoint) await umpireForgetPush(session, sub.endpoint).catch(() => {});
}

// Match alerts on this phone: whether they're on, turning them on, keeping
// the server's copy of the subscription current (a browser can renew it), and
// the umpire's test button. state: see alertsState.
export function usePushAlerts(session) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [devices, setDevices] = useState(null); // phones of this umpire with alerts on

  const refresh = useCallback(async () => {
    const canPush = browserCanPush();
    const key = canPush ? await fetchPushPublicKey() : null;
    let sub = canPush ? await currentSubscription() : null;
    const permission = canPush ? Notification.permission : 'default';
    // Allowed before but the subscription is gone (browser dropped it, or it
    // was made with an old key): sign up again quietly.
    if (key && permission === 'granted' && (!sub || !sameKey(sub, base64UrlToBytes(key)))) {
      try {
        sub = await subscribe(await registration(), key);
      } catch {
        sub = null;
      }
    }
    const next = alertsState({
      ios: isIos(),
      standalone: isStandalone(),
      pushSupported: canPush,
      permission,
      subscribed: Boolean(sub),
      serverReady: Boolean(key) || !canPush,
    });
    if (next === 'on' && sub && session) {
      umpireSavePush(session, sub.toJSON(), thisDevice())
        .then((res) => res?.ok && setDevices(res.devices ?? null))
        .catch(() => {});
    }
    setState(next);
  }, [session]);

  useEffect(() => {
    const t = setTimeout(refresh, 0);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const turnOn = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const key = await fetchPushPublicKey();
      if (!key) throw new Error('not configured');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const sub = await subscribe(await registration(), key);
      const res = await umpireSavePush(session, sub.toJSON(), thisDevice());
      if (!res?.ok) throw new Error(res?.error || 'save failed');
      setDevices(res.devices ?? null);
      setState('on');
    } catch {
      setError("Couldn't turn alerts on on this phone. Keep this page open instead — new matches still appear here.");
    } finally {
      setBusy(false);
    }
  }, [session]);

  return { state, busy, error, devices, turnOn, refresh };
}

// "Send test notification": the server pushes one to every phone of this
// umpire with alerts on. Says what happened, without promising delivery.
export function TestAlertButton({ session, disabled }) {
  const [status, setStatus] = useState(null); // { tone, text }
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await umpireTestPush(session);
      if (res?.ok) setStatus({ tone: 'ok', text: 'Sent — it should arrive within a few seconds. No alert? Check this phone’s notification settings.' });
      else if (res?.error === 'too_soon') setStatus({ tone: 'warn', text: 'Just sent one. Try again in half a minute.' });
      else if (res?.error === 'no_devices') setStatus({ tone: 'warn', text: 'Turn on alerts on this phone first.' });
      else setStatus({ tone: 'warn', text: 'Couldn’t send a test right now.' });
    } catch {
      setStatus({ tone: 'warn', text: 'No signal — try again in a moment.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={send}
        disabled={busy || disabled}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-4 text-sm font-bold text-white transition-transform duration-150 ease-out active:scale-[0.97] disabled:opacity-50"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Send test notification
      </button>
      {status && <p className={`mt-2 text-xs font-semibold ${status.tone === 'ok' ? 'text-emerald-300' : 'text-amber-200'}`}>{status.text}</p>}
    </div>
  );
}

// "Get an alert for each new match" on the waiting screen, while alerts are
// off on this phone. On iPhone that first needs the page on the Home Screen.
export default function MatchAlerts({ alerts }) {
  const { state, busy, error, turnOn } = alerts;
  if (!state || state === 'on' || state === 'unsupported' || state === 'unavailable') return null;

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
        <p className="mt-1 text-xs text-white/65">Notifications are blocked for this site. Allow them in the phone&rsquo;s settings for your browser, then come back here.</p>
      ) : (
        <>
          <p className="mt-1 text-xs text-white/65">
            Then you can lock the phone or use other apps between games — it buzzes 5 times when you get a match, and reminds you until you answer.
          </p>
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

import { useCallback, useEffect, useRef, useState } from 'react';
import { applyLatestVersion, checkForUpdate } from '../lib/appVersion';
import { markAutoUpdateTried, shouldAutoUpdate } from '../utils/autoUpdate';

const RECHECK_MS = 5 * 60 * 1000;
const FORCE_GAP_MS = 60 * 1000;

function sessionStore() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

// Keeps a long-open dashboard tab on the newest deploy. Phones keep tabs
// alive in the background for days; without this, coming back to one shows
// the build it first loaded (e.g. a plan picker without newer plans).
//
// Checks /version.json when the dashboard opens, whenever the tab comes back
// into view, and every few minutes while it is visible. When a newer build is
// live it switches to it by itself, but only while the organizer isn't in
// the middle of something (`busy`: a dialog open, an event being created),
// and only once per build per tab session (utils/autoUpdate), so a failed
// install can't cause a reload loop. Otherwise it reports the update so the
// page can show an "Update now" banner.
export default function useAutoUpdate({ busy = false } = {}) {
  const [build, setBuild] = useState(null); // live build id when it differs from ours
  const [updating, setUpdating] = useState(false);
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const applyUpdate = useCallback(() => {
    setUpdating(true);
    applyLatestVersion();
  }, []);

  const tryAuto = useCallback(
    (liveBuild) => {
      if (busyRef.current || document.visibilityState !== 'visible') return;
      const store = sessionStore();
      if (!store || !shouldAutoUpdate(liveBuild, store)) return;
      if (!markAutoUpdateTried(liveBuild, store)) return;
      applyUpdate();
    },
    [applyUpdate]
  );

  useEffect(() => {
    if (import.meta.env.DEV) return undefined;
    let cancelled = false;
    let lastForced = 0;

    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      const force = Date.now() - lastForced > FORCE_GAP_MS;
      if (force) lastForced = Date.now();
      try {
        const r = await checkForUpdate({ force });
        if (cancelled || !r.updateAvailable) return;
        const liveBuild = r.latestBuild || r.latest;
        setBuild(liveBuild);
        tryAuto(liveBuild);
      } catch {
        // Offline: try again next time the tab comes into view.
      }
    };

    check();
    const onVisible = () => check();
    const onPageShow = (e) => {
      if (e.persisted) check(); // restored from the back/forward cache
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onPageShow);
    const timer = setInterval(check, RECHECK_MS);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onPageShow);
      clearInterval(timer);
    };
  }, [tryAuto]);

  // A new build found while a dialog was open: switch once it closes.
  useEffect(() => {
    if (build && !busy) tryAuto(build);
  }, [build, busy, tryAuto]);

  return { updateAvailable: Boolean(build), updating, applyUpdate };
}

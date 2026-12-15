import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OAUTH_RETURN_KEY, useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { oauthErrorFromUrl, safeReturnPath } from '../utils/oauthReturn';

// A marker older than this is from an abandoned attempt (they went to
// Google, then wandered off) and is ignored.
const MARKER_MAX_AGE_MS = 15 * 60 * 1000;
const STEP_TIMEOUT_MS = 15000;

function readMarker() {
  try {
    const raw = sessionStorage.getItem(OAUTH_RETURN_KEY);
    if (!raw) return null;
    const marker = JSON.parse(raw);
    if (!marker || typeof marker !== 'object') return null;
    if (!(Date.now() - Number(marker.at) < MARKER_MAX_AGE_MS)) return null;
    return marker;
  } catch {
    return null;
  }
}

function clearMarker() {
  try {
    sessionStorage.removeItem(OAUTH_RETURN_KEY);
  } catch {
    // Nothing to clear.
  }
}

function stripErrorFromUrl() {
  const url = new URL(window.location.href);
  ['error', 'error_code', 'error_description'].forEach((k) => url.searchParams.delete(k));
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
}

const withTimeout = (promise, message) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), STEP_TIMEOUT_MS))]);

// Runs on the login pages, where Google sends people back to. Once the
// session from the redirect is in, it asks for the 2FA code if the account
// has one (onMfa), otherwise sets up a new account's role/name and hands
// over to the page's own finish step (onDone) with the saved deep link.
// `busy` is true while this is happening, so the page can show "Signing you
// in…" instead of flashing the email form.
export default function useOAuthReturn({ onMfa, onDone }) {
  const { user, loading, getAal, mfaListFactors, finishOAuthSignIn, signOut } = useAuth();
  const { pushToast } = useToast();
  const [busy, setBusy] = useState(() => Boolean(readMarker()) && !oauthErrorFromUrl(window.location.search, window.location.hash));
  const handled = useRef(false);
  const callbacks = useRef({ onMfa, onDone });
  useLayoutEffect(() => {
    callbacks.current = { onMfa, onDone };
  });

  useEffect(() => {
    if (loading || handled.current) return;
    const marker = readMarker();
    if (!marker) {
      // Not coming back from Google (or the attempt is stale) — leave any
      // error in the URL alone, it belongs to something else.
      clearMarker();
      setBusy(false);
      return;
    }
    handled.current = true;
    clearMarker();
    const urlError = oauthErrorFromUrl(window.location.search, window.location.hash);
    if (urlError) {
      stripErrorFromUrl();
      pushToast(urlError, 'error');
      setBusy(false);
      return;
    }
    if (!user) {
      // Came back without a session (pressed Back on Google's page).
      setBusy(false);
      return;
    }
    const from = safeReturnPath(marker.from);
    (async () => {
      try {
        const { data: aal } = await withTimeout(getAal(), 'Taking longer than usual — please try again.');
        if (aal && aal.currentLevel !== aal.nextLevel) {
          const { data: factors, error } = await withTimeout(mfaListFactors(), 'Taking longer than usual — please try again.');
          if (error) throw error;
          const totp = factors?.totp?.find((f) => f.status === 'verified');
          if (!totp) throw new Error('Could not find your authenticator factor. Please try again.');
          setBusy(false);
          callbacks.current.onMfa(totp.id, from);
          return;
        }
        try {
          await withTimeout(finishOAuthSignIn(user, marker.role), 'Taking longer than usual — please try again.');
        } catch {
          // Setting up a new account's role/name is best effort — still let
          // them in; ProtectedRoute sends them to their own home page.
        }
        await callbacks.current.onDone(user.id, from);
      } catch (err) {
        pushToast(err.message, 'error');
        await signOut().catch(() => {});
        setBusy(false);
      }
    })();
  }, [loading, user, getAal, mfaListFactors, finishOAuthSignIn, signOut, pushToast]);

  return busy;
}

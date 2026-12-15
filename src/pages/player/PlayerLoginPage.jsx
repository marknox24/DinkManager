import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogIn, ShieldCheck } from 'lucide-react';
import Logo from '../../components/ui/Logo';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import AuthSplitLayout from '../../components/auth/AuthSplitLayout';
import RoleToggle from '../../components/auth/RoleToggle';
import SocialLoginButtons, { SOCIAL_LOGIN_ENABLED } from '../../components/auth/SocialLoginButtons';
import useSeo from '../../hooks/useSeo';
import useOAuthReturn from '../../hooks/useOAuthReturn';

const REMEMBER_KEY = 'dinkmanager_remembered_player_email';

export default function PlayerLoginPage() {
  useSeo({ title: 'Player sign in | DinkManager', noindex: true });
  const { signIn, signOut, getAal, refreshAal, mfaListFactors, mfaChallenge, mfaVerify } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [step, setStep] = useState('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState(null);
  // Set when this sign-in came back from Google (see LoginPage).
  const [oauthReturn, setOauthReturn] = useState(null);

  useEffect(() => {
    const saved = localStorage.getItem(REMEMBER_KEY);
    if (saved) setEmail(saved);
  }, []);

  // A hung request (slow wifi at a crowded venue) used to leave the button
  // disabled forever with no feedback — the exact condition that makes
  // someone reload and try again, doubling the load on an already-struggling
  // server. This caps every network step in the login flow so the form
  // always re-enables with a clear message instead of hanging silently.
  const SIGN_IN_TIMEOUT_MS = 15000;
  const withTimeout = (promise, message) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), SIGN_IN_TIMEOUT_MS))]);

  const finishLogin = (oauth = oauthReturn) => {
    if (!oauth) {
      if (rememberMe) {
        localStorage.setItem(REMEMBER_KEY, email);
      } else {
        localStorage.removeItem(REMEMBER_KEY);
      }
    }
    const from = oauth ? oauth.from : location.state?.from?.pathname;
    navigate(from || '/player/dashboard', { replace: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const { error } = await withTimeout(signIn(email, password), "Taking longer than usual. Please wait — don't tap Sign in again.");
      if (error) {
        pushToast(error.message, 'error');
        return;
      }
      const { data: aal } = await withTimeout(getAal(), "Taking longer than usual — please try again.");
      if (aal && aal.currentLevel !== aal.nextLevel) {
        const { data: factorsData, error: factorsError } = await withTimeout(mfaListFactors(), "Taking longer than usual — please try again.");
        if (factorsError) {
          pushToast(factorsError.message, 'error');
          return;
        }
        const totpFactor = factorsData?.totp?.find((f) => f.status === 'verified');
        if (!totpFactor) {
          pushToast('Could not find your authenticator factor. Please try again.', 'error');
          return;
        }
        setMfaFactorId(totpFactor.id);
        setStep('mfa');
        return;
      }
      finishLogin();
    } catch (err) {
      pushToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyMfa = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const { data: challenge, error: challengeError } = await withTimeout(mfaChallenge(mfaFactorId), "Taking longer than usual — please try again.");
      if (challengeError) throw challengeError;
      const { error: verifyError } = await withTimeout(mfaVerify(mfaFactorId, challenge.id, mfaCode), "Taking longer than usual — please try again.");
      if (verifyError) throw verifyError;
      await withTimeout(refreshAal(), "Taking longer than usual — please try again.");
      finishLogin();
    } catch (err) {
      pushToast(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const oauthBusy = useOAuthReturn({
    onMfa: (factorId, from) => {
      setOauthReturn({ from });
      setMfaFactorId(factorId);
      setStep('mfa');
    },
    onDone: (_userId, from) => {
      const oauth = { from };
      setOauthReturn(oauth);
      finishLogin(oauth);
    },
  });

  const backToCredentials = async () => {
    await signOut();
    setOauthReturn(null);
    setStep('credentials');
    setMfaCode('');
    setMfaFactorId(null);
  };

  return (
    <AuthSplitLayout>
      {oauthBusy ? (
        <div className="flex flex-col items-center py-16 text-center">
          <Logo size={44} />
          <p className="mt-4 text-sm font-semibold text-ink-500">Signing you in with Google…</p>
        </div>
      ) : step === 'credentials' ? (
        <>
          <Link to="/" className="mb-4 inline-flex w-fit items-center gap-1 text-xs font-semibold text-ink-500 hover:text-ink-800">
            ← Back to website
          </Link>
          <div className="mb-6 flex flex-col items-center text-center">
            <Logo size={44} />
            <h1 className="mt-3 font-display text-xl font-bold text-ink-900">Welcome back</h1>
            <p className="mt-1 text-sm text-ink-500">Sign in to track your registrations</p>
          </div>

          <RoleToggle value="player" mode="login" />

          {SOCIAL_LOGIN_ENABLED && (
            <>
              <SocialLoginButtons role="player" from={location.state?.from?.pathname ?? null} />
              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-ink-100" />
                <span className="text-xs font-semibold text-ink-400">or sign in with email</span>
                <div className="h-px flex-1 bg-ink-100" />
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div>
              <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-ink-500">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
              />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="block text-xs font-bold uppercase tracking-wide text-ink-500">Password</label>
                <Link to="/forgot-password" className="text-xs font-semibold text-brand-600">
                  Forgot password?
                </Link>
              </div>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-ink-600">
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
                className="h-4 w-4 rounded border-ink-300 text-brand-600 focus:ring-brand-400"
              />
              Remember me
            </label>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
            >
              <LogIn size={15} /> {submitting ? 'Signing in…' : 'Sign in'}
            </button>
          </form>

          <p className="mt-5 text-center text-sm text-ink-500">
            New here?{' '}
            <Link to="/player/signup" className="font-semibold text-brand-600">
              Create a player account
            </Link>
          </p>
        </>
      ) : (
        <>
          <div className="mb-6 flex flex-col items-center text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-md shadow-brand-600/20">
              <ShieldCheck size={22} strokeWidth={2.2} />
            </span>
            <h1 className="mt-3 font-display text-xl font-bold text-ink-900">Two-factor verification</h1>
            <p className="mt-1 text-sm text-ink-500">Enter the 6-digit code from your authenticator app</p>
          </div>

          <form onSubmit={handleVerifyMfa} className="flex flex-col gap-4">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
              placeholder="000000"
              className="w-full rounded-xl border border-ink-200 px-3.5 py-3 text-center font-mono text-lg tracking-[0.4em] outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
              autoFocus
            />
            <button
              type="submit"
              disabled={submitting || mfaCode.length !== 6}
              className="flex items-center justify-center gap-1.5 rounded-xl bg-brand-600 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
            >
              {submitting ? 'Verifying…' : 'Verify and sign in'}
            </button>
          </form>

          <button onClick={backToCredentials} className="mt-4 w-full text-center text-sm font-semibold text-ink-500 hover:text-ink-700">
            Use a different account
          </button>
        </>
      )}
    </AuthSplitLayout>
  );
}

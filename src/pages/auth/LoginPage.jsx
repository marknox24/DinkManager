import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Eye, EyeOff, LogIn, ShieldCheck } from 'lucide-react';
import Logo from '../../components/ui/Logo';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { supabase } from '../../lib/supabaseClient';
import AuthSplitLayout from '../../components/auth/AuthSplitLayout';
import RoleToggle from '../../components/auth/RoleToggle';
import SocialLoginButtons, { SOCIAL_LOGIN_ENABLED } from '../../components/auth/SocialLoginButtons';
import { rememberPlan } from '../../utils/pendingPlan';
import useSeo from '../../hooks/useSeo';
import useOAuthReturn from '../../hooks/useOAuthReturn';

const REMEMBER_KEY = 'dinkmanager_remembered_organizer_email';

export default function LoginPage() {
  useSeo({ title: 'Sign in | DinkManager', noindex: true });
  const { signIn, signOut, getAal, refreshAal, mfaListFactors, mfaChallenge, mfaVerify } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [step, setStep] = useState('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState(null);
  // Set when this sign-in came back from Google: there's no email to
  // remember, and the deep link was carried across the redirect.
  const [oauthReturn, setOauthReturn] = useState(null);

  useEffect(() => {
    const saved = localStorage.getItem(REMEMBER_KEY);
    if (saved) setEmail(saved);
  }, []);

  // A returning user who picked a plan on the website (?plan=pro) gets it
  // pre-selected in the dashboard's pricing pop-up after logging in.
  const [searchParams] = useSearchParams();
  useEffect(() => {
    rememberPlan(searchParams.get('plan'));
  }, [searchParams]);

  // A hung request (slow wifi at a crowded venue) used to leave the button
  // disabled forever with no feedback — the exact condition that makes
  // someone reload and try again, doubling the load on an already-struggling
  // server. This caps every network step in the login flow so the form
  // always re-enables with a clear message instead of hanging silently.
  const SIGN_IN_TIMEOUT_MS = 15000;
  const withTimeout = (promise, message) =>
    Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), SIGN_IN_TIMEOUT_MS))]);

  const finishLogin = async (userId, oauth = oauthReturn) => {
    if (!oauth) {
      if (rememberMe) {
        localStorage.setItem(REMEMBER_KEY, email);
      } else {
        localStorage.removeItem(REMEMBER_KEY);
      }
    }
    // A specific deep link (e.g. an event page) always wins — only decide
    // by account type when there's nowhere more specific to send them.
    const from = oauth ? oauth.from : location.state?.from?.pathname;
    if (from) {
      navigate(from, { replace: true });
      return;
    }
    // AuthContext's own profile fetch is async and may not have resolved
    // yet at this exact moment, so this reads is_admin directly rather than
    // risking a stale/not-yet-loaded value from useAuth(). userId comes
    // from signIn()'s own response — no extra getUser() round trip needed.
    const { data: prof } = await withTimeout(
      supabase.from('profiles').select('is_admin').eq('id', userId).maybeSingle(),
      "Couldn't load your account — please try again."
    );
    navigate(prof?.is_admin ? '/admin' : '/dashboard', { replace: true });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const { data, error } = await withTimeout(signIn(email, password), "Taking longer than usual. Please wait — don't tap Sign in again.");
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
      await finishLogin(data.user.id);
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
      const { data: verified, error: verifyError } = await withTimeout(
        mfaVerify(mfaFactorId, challenge.id, mfaCode),
        "Taking longer than usual — please try again."
      );
      if (verifyError) throw verifyError;
      await withTimeout(refreshAal(), "Taking longer than usual — please try again.");
      await finishLogin(verified.user.id);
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
    onDone: async (userId, from) => {
      const oauth = { from };
      setOauthReturn(oauth);
      try {
        await finishLogin(userId, oauth);
      } catch {
        navigate(from || '/dashboard', { replace: true });
      }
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
            <p className="mt-1 text-sm text-ink-500">Sign in to manage your tournaments</p>
          </div>

          <RoleToggle value="organizer" mode="login" />

          {SOCIAL_LOGIN_ENABLED && (
            <>
              <SocialLoginButtons role="organizer" from={location.state?.from?.pathname ?? null} />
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
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl border border-ink-200 px-3.5 py-2.5 pr-10 text-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  tabIndex={-1}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-ink-400 hover:text-ink-600"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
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
            New organizer?{' '}
            <Link to="/signup" className="font-semibold text-brand-600">
              Create an account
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

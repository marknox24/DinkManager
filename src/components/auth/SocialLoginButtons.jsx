import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';

// Google sign-in needs the Google provider switched on in Supabase (Auth →
// Providers → Google) with the login pages in the allowed redirect URLs.
// Set this to false to hide the button everywhere if that's ever turned off.
export const SOCIAL_LOGIN_ENABLED = true;

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.7-6.1 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 6.1 29.6 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.7-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.6 6.1 29.6 4 24 4c-7.4 0-13.8 4.2-17.7 10.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.5 0 10.4-2.1 14.1-5.6l-6.5-5.5c-2 1.5-4.6 2.4-7.6 2.4-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.9 39.6 16.4 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.4l6.5 5.5C39.4 37.1 44 31.1 44 24c0-1.3-.1-2.7-.4-3.5z"
      />
    </svg>
  );
}

// `from` is the page to land on after signing in (a deep link the login
// page was sent from), carried across the Google redirect.
export default function SocialLoginButtons({ role, from = null }) {
  const { signInWithOAuth } = useAuth();
  const { pushToast } = useToast();
  const [pending, setPending] = useState(false);

  // Pressing Back on Google's page can restore this page from the browser's
  // cache with the button still disabled — re-enable it.
  useEffect(() => {
    const onShow = (e) => {
      if (e.persisted) setPending(false);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const handleClick = async () => {
    setPending(true);
    try {
      const { error } = await signInWithOAuth('google', role, from);
      if (error) throw error;
      // On success the browser goes to Google, so `pending` stays on.
    } catch (err) {
      pushToast(err.message || 'Could not start Google sign-in. Please try again.', 'error');
      setPending(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={pending}
      className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-ink-200 bg-white py-2.5 text-sm font-bold text-ink-700 shadow-sm transition-[background-color,transform] duration-150 ease-out hover:bg-ink-50 active:scale-[0.98] disabled:opacity-60"
    >
      <GoogleIcon /> {pending ? 'Opening Google…' : 'Continue with Google'}
    </button>
  );
}

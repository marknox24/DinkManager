import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient';
import { clearCachedRegistrations } from '../hooks/useOfflineCache';

const AuthContext = createContext(null);

// Set right before a Google sign-in redirect: which tab started it (so a new
// account gets the right role) and the page to land on afterwards. Google
// sends the browser back to the login page, which finishes the sign-in
// (see useOAuthReturn).
export const OAUTH_RETURN_KEY = 'dm_oauth_return';

// Shared by every service-role-only Edge Function call below (admin
// account management, and the organizer-facing staff invite) — Edge
// Function errors surface here without a parsed body by default, so this
// pulls the real message out of the response instead of a generic
// "non-2xx" string.
async function invokeAdminFunction(name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    const message = await error.context?.json?.().then((b) => b?.error).catch(() => null);
    throw new Error(message || error.message);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(isSupabaseConfigured);
  const [aal, setAal] = useState(null);
  // Bumped when finishOAuthSignIn writes a fresh profile, so a profile fetch
  // that started before that write can't land afterwards with the old role.
  const profileWrites = useRef(0);

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  const userId = session?.user?.id ?? null;

  // Tracks whether the signed-in session still owes a pending 2FA challenge
  // (a TOTP factor is enrolled but hasn't been verified yet this session).
  useEffect(() => {
    if (!isSupabaseConfigured || !userId) {
      setAal(null);
      return;
    }
    supabase.auth.mfa.getAuthenticatorAssuranceLevel().then(({ data }) => {
      if (data) setAal(data);
    });
  }, [userId, session]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    // Wait for the initial session check to resolve before concluding
    // there's no user. Without this, on a fresh page load this effect's
    // first pass sees userId still null (the session promise above hasn't
    // resolved yet) and flips profileLoading to false — a one-tick window
    // where a signed-in user's profile reads as null/not-loading, which is
    // enough for a role or admin gate reading it that same tick to redirect
    // somewhere wrong before the real profile ever arrives.
    if (loading) return;
    if (!userId) {
      setProfile(null);
      setProfileLoading(false);
      return;
    }
    const cacheKey = `dm_cached_profile:${userId}`;
    // Seed from the last-known-good profile immediately, before the network
    // call below even starts — offline, this is what lets role/isAdmin/
    // accountType resolve to a real (if slightly stale) value on this tick
    // instead of null, and the .catch()/.finally() below are what actually
    // fix the bug this replaces: a rejected fetch previously never called
    // setProfileLoading(false) at all, so profileLoading (and everything
    // gated on it, like ProtectedRoute) hung forever the moment this went
    // offline instead of falling back to the cache.
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) setProfile(JSON.parse(cached).profile);
    } catch {
      // Malformed/unavailable storage — fall through to the network fetch.
    }
    setProfileLoading(true);
    const writesAtStart = profileWrites.current;
    supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle()
      .then(({ data }) => {
        if (!data || profileWrites.current !== writesAtStart) return;
        setProfile(data);
        try {
          localStorage.setItem(cacheKey, JSON.stringify({ profile: data, cachedAt: Date.now() }));
        } catch {
          // Storage full/unavailable — the in-memory profile is still correct.
        }
      })
      .catch(() => {
        // Offline or network error: keep whatever was seeded from cache
        // above (or null if there was none) rather than clearing a
        // known-good profile just because this one fetch failed.
      })
      .finally(() => setProfileLoading(false));
  }, [userId, loading]);

  // Finishes a Google sign-in for a brand-new account. Supabase's OAuth flow
  // can't carry an intended role the way email/password signUp's
  // `options.data` does, so the handle_new_user DB trigger defaults new
  // Google users to 'organizer' and leaves display_name empty (Google sends
  // full_name/name instead). For a profile created in the last few minutes
  // this sets the role the Player/Organizer tab asked for and fills in the
  // name. An existing account is never changed. Awaited by the login page
  // before it navigates, so a new player never bounces through the organizer
  // dashboard on a stale role. Returns the profile's role.
  const finishOAuthSignIn = async (user, intendedRole) => {
    const { data: prof } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (!prof) return null;
    const createdRecently = Date.now() - new Date(prof.created_at).getTime() < 10 * 60 * 1000;
    if (!createdRecently) return prof.role;
    const patch = {};
    if ((intendedRole === 'player' || intendedRole === 'organizer') && prof.role !== intendedRole) patch.role = intendedRole;
    const googleName = (user.user_metadata?.full_name || user.user_metadata?.name || '').trim();
    if (!prof.display_name && googleName) patch.display_name = googleName.slice(0, 80);
    if (Object.keys(patch).length === 0) return prof.role;
    const { data: updated } = await supabase.from('profiles').update(patch).eq('id', user.id).select().maybeSingle();
    if (!updated) return prof.role;
    profileWrites.current += 1;
    setProfile(updated);
    try {
      localStorage.setItem(`dm_cached_profile:${user.id}`, JSON.stringify({ profile: updated, cachedAt: Date.now() }));
    } catch {
      // Storage full/unavailable — the in-memory profile is still correct.
    }
    return updated.role;
  };

  const needsMfaChallenge = Boolean(aal && aal.currentLevel !== aal.nextLevel);

  // Trial accounts (issued via the admin panel) carry an expiry on their
  // profile row. Once past it, ProtectedRoute hard-locks every route behind
  // it regardless of role — this flag is the single source of truth for that.
  const isExpired = Boolean(profile?.access_expires_at && new Date(profile.access_expires_at) < new Date());
  const isAdmin = Boolean(profile?.is_admin);

  // Single derived source for the user-facing "Account Type" label and any
  // role-hierarchy decisions (ADMIRAL > ORGANIZER > PLAYER). is_admin stays
  // an orthogonal flag on the existing 'organizer'/'player' role column
  // rather than a third role value — that keeps every existing role check
  // (RLS, ProtectedRoute, EventAccessContext) unchanged; this just labels
  // the is_admin case distinctly instead of showing "Organizer" for admins.
  const accountType = isAdmin ? 'admiral' : profile?.role === 'player' ? 'player' : 'organizer';

  // Called right after a successful MFA verification, before navigating away
  // from the login page. The `aal` effect above would also pick this up on
  // its own, but only once the session-change event finishes propagating —
  // awaiting this explicitly guarantees `needsMfaChallenge` is already false
  // by the time ProtectedRoute renders the destination route, so a just-
  // verified user is never bounced back to the login page by a stale value.
  const refreshAal = async () => {
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data) setAal(data);
  };

  const value = useMemo(
    () => ({
      session,
      user: session?.user ?? null,
      loading,
      profile,
      profileLoading,
      role: profile?.role ?? null,
      needsMfaChallenge,
      refreshAal,
      isExpired,
      isAdmin,
      accountType,
      // Admin-only: invites a temporary customer by email (real auth user +
      // profile row with access_expires_at/max_events set). Runs server-side
      // in the create-trial-account Edge Function since only the service
      // role can send invites — the function re-checks is_admin itself, so
      // this call is safe to expose even though the client-side isAdmin
      // flag above is only a UI convenience, not the real access control.
      createTrialAccount: ({ email, days, maxEvents, role: trialRole }) =>
        invokeAdminFunction('create-trial-account', { email, days, maxEvents, role: trialRole, origin: window.location.origin }),
      // Admin-only: edit a customer's trial terms, set a password by hand so
      // it can be handed to them directly, or remove the account outright.
      // All three run server-side in admin-manage-customer for the same
      // reason as createTrialAccount above (service-role only operations).
      updateCustomer: ({ userId, days, maxEvents }) => invokeAdminFunction('admin-manage-customer', { action: 'update', userId, days, maxEvents }),
      setCustomerPassword: ({ userId, password }) => invokeAdminFunction('admin-manage-customer', { action: 'set_password', userId, password }),
      deleteCustomer: (userId) => invokeAdminFunction('admin-manage-customer', { action: 'delete', userId }),
      // Organizer-facing: invites a "table committee" helper onto one event
      // with a per-feature permission set. Runs server-side in
      // invite-event-staff since inviting by email needs the service role;
      // the function re-checks the caller owns the event itself.
      inviteEventStaff: ({ eventId, email, permissions, temporaryAccess }) =>
        invokeAdminFunction('invite-event-staff', { eventId, email, permissions, temporaryAccess, origin: window.location.origin }),
      // Admin-only: approves a manual/QR subscription_requests row — invites
      // the email (or grants directly onto an existing account) and grants
      // +1 event credit. Runs server-side in approve-subscription-request
      // for the same reason as createTrialAccount above (admin.auth.admin
      // calls need the service role).
      approveSubscriptionRequest: (requestId) =>
        invokeAdminFunction('approve-subscription-request', { requestId, origin: window.location.origin }),
      signUp: (email, password, displayName, role = 'organizer') =>
        supabase.auth.signUp({
          email,
          password,
          options: { data: { display_name: displayName, role }, emailRedirectTo: `${window.location.origin}/verify-email` },
        }),
      resendVerificationEmail: (email) =>
        supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: `${window.location.origin}/verify-email` } }),
      signIn: (email, password) => supabase.auth.signInWithPassword({ email, password }),
      // Always returns to the matching login page (only two URLs to allow in
      // Supabase's redirect list), which finishes the sign-in: 2FA code if
      // the account has one, new-account role, then the saved deep link.
      // prompt=select_account so a shared venue laptop never silently signs
      // in as whoever used Google on it last.
      signInWithOAuth: (provider, role = 'organizer', from = null) => {
        try {
          sessionStorage.setItem(OAUTH_RETURN_KEY, JSON.stringify({ role, from, at: Date.now() }));
        } catch {
          // Storage blocked — the sign-in still works, it just lands on the
          // default home page and a new player account starts as organizer.
        }
        return supabase.auth.signInWithOAuth({
          provider,
          options: {
            redirectTo: `${window.location.origin}${role === 'player' ? '/player/login' : '/login'}`,
            queryParams: { prompt: 'select_account' },
          },
        });
      },
      finishOAuthSignIn,
      // Registrations cached offline carry player names/emails/phone
      // numbers — clear them for whoever signs in next on this device. The
      // actual sign-out always proceeds even if this best-effort cleanup fails.
      signOut: async () => {
        await supabase.auth.signOut();
        clearCachedRegistrations().catch(() => {});
      },
      resetPasswordForEmail: (email) =>
        supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` }),
      updatePassword: (password) => supabase.auth.updateUser({ password }),
      // 2FA (TOTP) — enrollment lives on the Account page, the challenge step
      // lives in the login flow. getAal() is called directly right after a
      // password sign-in so the login page doesn't have to wait on state
      // propagation to know whether to show the code-entry step.
      getAal: () => supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      mfaEnroll: () => supabase.auth.mfa.enroll({ factorType: 'totp' }),
      mfaChallenge: (factorId) => supabase.auth.mfa.challenge({ factorId }),
      mfaVerify: (factorId, challengeId, code) => supabase.auth.mfa.verify({ factorId, challengeId, code }),
      mfaUnenroll: (factorId) => supabase.auth.mfa.unenroll({ factorId }),
      mfaListFactors: () => supabase.auth.mfa.listFactors(),
    }),
    [session, loading, profile, profileLoading, needsMfaChallenge]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

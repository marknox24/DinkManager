// Google (via Supabase) reports a failed or cancelled sign-in as
// ?error=...&error_description=... in the query string or the hash.
export function oauthErrorFromUrl(search, hash) {
  for (const raw of [search, hash]) {
    const params = new URLSearchParams(String(raw || '').replace(/^[?#]/, ''));
    const code = params.get('error');
    if (!code) continue;
    if (code === 'access_denied') return 'Google sign-in was cancelled.';
    const description = params.get('error_description');
    return description ? `Google sign-in failed: ${description}` : 'Google sign-in failed. Please try again.';
  }
  return null;
}

// Only allow in-app paths as the landing page (never another site).
export function safeReturnPath(from) {
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/\\') ? from : null;
}

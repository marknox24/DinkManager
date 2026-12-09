import { supabase } from '../lib/supabaseClient';

// The signed-in organizer's library of custom round-robin match orders,
// by team count (profiles.match_sequences; see utils/matchSequence.js).
// Helpers signed in with their own account see their own (usually empty)
// library; a category's saved order still works for everyone.
export async function loadMySequences() {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) return {};
  const { data, error } = await supabase.from('profiles').select('match_sequences').eq('id', uid).maybeSingle();
  if (error) throw error;
  return data?.match_sequences || {};
}

// Saves (or with pairs = null, removes) the library order for n-team pools.
export async function saveMySequence(n, pairs) {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) throw new Error('Sign in to save match orders.');
  const current = await loadMySequences();
  const next = { ...current };
  if (pairs) next[String(n)] = pairs;
  else delete next[String(n)];
  const { error } = await supabase
    .from('profiles')
    .update({ match_sequences: Object.keys(next).length ? next : null })
    .eq('id', uid);
  if (error) throw error;
  return next;
}

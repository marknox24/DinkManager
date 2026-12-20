import { supabase } from '../lib/supabaseClient';

// "Adjust standings": an organizer's manual final order for one round-robin
// pool (brackets.manual_order*, see supabase/add_manual_standings.sql and
// utils/standings.js applyManualOrder). Writes go through the brackets RLS
// policy (owner, or staff with bracket permission, event not finished).

// order: team ids best first. base: the calculated order the organizer saw
// (calculatedOrderIds), so a later results change can be flagged.
export async function saveManualStandings(bracketId, { order, note, base }) {
  const { data, error } = await supabase
    .from('brackets')
    .update({
      manual_order: order,
      manual_order_note: note.trim().slice(0, 300),
      manual_order_base: base,
      manual_order_at: new Date().toISOString(),
    })
    .eq('id', bracketId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function clearManualStandings(bracketId) {
  const { data, error } = await supabase
    .from('brackets')
    .update({ manual_order: null, manual_order_note: null, manual_order_base: null, manual_order_at: null })
    .eq('id', bracketId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

// The knockout drawn from these standings, if any: { drawn, started }.
// drawn = any knockout match exists (qualifiers were taken from the
// standings then); started = one of them has begun or has a score, after
// which who qualified can no longer change.
const hasBegun = (m) => m.status !== 'scheduled' || m.started_at || m.score_a != null || m.score_b != null;

export async function knockoutState(categoryId) {
  const { data: po, error } = await supabase.from('brackets').select('id').eq('category_id', categoryId).eq('kind', 'playoff').maybeSingle();
  if (error) throw error;
  if (!po) return { drawn: false, started: false, bracketId: null };
  const { data: rows, error: mErr } = await supabase.from('matches').select('id, status, started_at, score_a, score_b').eq('bracket_id', po.id);
  if (mErr) throw mErr;
  return { drawn: rows.length > 0, started: rows.some(hasBegun), bracketId: po.id };
}

// Undo a knockout draw nobody has started playing, so the organizer can
// change who qualifies and draw it again. Deleting the playoff bracket
// removes its teams and matches with it (on delete cascade); the playoff
// plan on the category is untouched, so "Generate" works as before.
export async function undoKnockoutDraw(categoryId) {
  const state = await knockoutState(categoryId);
  if (!state.bracketId) return;
  if (state.started) throw new Error('A knockout match has already started, so the draw can no longer be undone.');
  const { error } = await supabase.from('brackets').delete().eq('id', state.bracketId).eq('kind', 'playoff');
  if (error) throw error;
}

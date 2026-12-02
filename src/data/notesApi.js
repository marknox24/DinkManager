import { supabase } from '../lib/supabaseClient';

// Private organizer/staff notes on registrations. See registration_notes in
// schema.sql: event and author are stamped server-side, and players can never
// read these.

// Every note in the event, newest first, grouped by registration id.
export async function listRegistrationNotes(eventId) {
  const { data, error } = await supabase
    .from('registration_notes')
    .select('id, registration_id, body, author_id, author_name, created_at')
    .eq('event_id', eventId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  const byReg = {};
  data.forEach((n) => {
    (byReg[n.registration_id] ||= []).push(n);
  });
  return byReg;
}

// Until add_registration_notes.sql is applied the table doesn't exist; show
// no notes rather than an error on every Registrations page load.
export async function listRegistrationNotesSafe(eventId) {
  try {
    return await listRegistrationNotes(eventId);
  } catch {
    return {};
  }
}

export async function addRegistrationNote(registrationId, body) {
  const { data, error } = await supabase
    .from('registration_notes')
    .insert({ registration_id: registrationId, body })
    .select('id, registration_id, body, author_id, author_name, created_at')
    .single();
  if (error) throw error;
  return data;
}

export async function deleteRegistrationNote(noteId) {
  const { error } = await supabase.from('registration_notes').delete().eq('id', noteId);
  if (error) throw error;
}

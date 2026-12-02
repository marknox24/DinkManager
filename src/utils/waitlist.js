// Mirrors assign_registration_waitlist() in schema.sql, which is what really
// decides: a new sign-up goes on the waiting list when the organizer closed
// the category or it already holds max_slots pending+approved entries.
// Returns 'closed', 'full' or null (open).
export function waitlistReason(category, activeCount) {
  if (!category) return null;
  if (category.registration_closed) return 'closed';
  if (category.max_slots != null && (activeCount || 0) >= category.max_slots) return 'full';
  return null;
}

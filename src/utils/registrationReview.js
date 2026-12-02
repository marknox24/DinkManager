import { IdCard, Link2, Receipt } from 'lucide-react';
import { registrationProfiles } from './socialProfile';

// The tabs of the organizer's Review registration modal — only what this
// registration actually has. A waiting-list entry always gets a Payment tab
// so "no payment yet" is stated rather than silently missing.
export function reviewTabs(r) {
  const tabs = [];
  if (r.photo_path) tabs.push({ id: 'photo_path', label: r.player2_name ? 'Player 1 ID' : 'ID photo', icon: IdCard, file: 'photo_path' });
  if (r.player2_photo_path) tabs.push({ id: 'player2_photo_path', label: 'Player 2 ID', icon: IdCard, file: 'player2_photo_path' });
  if (r.payment_proof_path || r.status === 'waitlisted') tabs.push({ id: 'payment', label: 'Payment', icon: Receipt, file: r.payment_proof_path ? 'payment_proof_path' : null });
  if (registrationProfiles(r).some((p) => p.url)) tabs.push({ id: 'links', label: 'Profile links', icon: Link2 });
  return tabs;
}

// What a row's Review button has to show: how many things there are to look
// at, and a tooltip naming them ("2 IDs, receipt, profile link").
export function reviewSummary(r) {
  const ids = [r.photo_path, r.player2_photo_path].filter(Boolean).length;
  const links = registrationProfiles(r).filter((p) => p.url).length;
  const parts = [];
  if (ids) parts.push(ids === 2 ? '2 IDs' : 'ID photo');
  if (r.payment_proof_path) parts.push('payment receipt');
  if (links) parts.push(links === 2 ? '2 profile links' : 'profile link');
  return { count: ids + (r.payment_proof_path ? 1 : 0) + links, title: parts.length ? `Review ${parts.join(', ')}` : 'Review registration' };
}

// Waiting-list entries don't pay up front; say so next to their status.
export function needsPaymentNote(r) {
  return r.status === 'waitlisted' && !r.payment_proof_path;
}

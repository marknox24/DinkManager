// Refunded registrations (status 'refunded', with refund_amount /
// refunded_at / refund_note) and the private "check your status" link a
// player gets after registering. Pure apart from the small localStorage
// helpers at the bottom, which never throw.

// Intl picks the symbol for the category's currency (₱, $, €…).
export function formatMoney(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'PHP' }).format(Number(amount) || 0);
  } catch {
    return (Number(amount) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}

export function formatShortDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// { count, total } of the refunded registrations, optionally for one category.
export function refundSummary(registrations, categoryId = null) {
  let count = 0;
  let total = 0;
  for (const r of registrations || []) {
    if (r.status !== 'refunded' || (categoryId && r.category_id !== categoryId)) continue;
    count += 1;
    total += Number(r.refund_amount) || 0;
  }
  return { count, total: Math.round(total * 100) / 100 };
}

// "₱500.00 · Dec 4, 2026 · GCash ref 1234" under a refunded row.
export function refundLine(registration, currency) {
  const parts = [];
  if (registration.refund_amount != null) parts.push(formatMoney(registration.refund_amount, currency));
  if (registration.refunded_at) parts.push(formatShortDate(registration.refunded_at));
  if (registration.refund_note) parts.push(registration.refund_note);
  return parts.join(' · ');
}

// A refund amount typed by the organizer: blank = not recorded (null),
// otherwise a non-negative number with at most 2 decimals. undefined = invalid.
export function parseRefundAmount(text) {
  const t = String(text ?? '').trim().replace(/,/g, '');
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  return Number(t);
}

// /e/<slug>/status/<id> or /t/<token>/status/<id>.
export function statusPath(linkBase, registrationId) {
  return `${linkBase}/status/${registrationId}`;
}

const STORAGE_KEY = 'dm.myRegistrations';

// Registrations made on this device: [{ id, eventId, categoryName, names, at }].
export function savedRegistrations(eventId = null) {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return eventId ? list.filter((r) => r.eventId === eventId) : list;
  } catch {
    return [];
  }
}

export function rememberRegistration(entry) {
  try {
    const list = savedRegistrations().filter((r) => r.id !== entry.id);
    list.unshift({ ...entry, at: new Date().toISOString() });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 30)));
  } catch {
    // Private mode / storage blocked: the link on the success screen still works.
  }
}

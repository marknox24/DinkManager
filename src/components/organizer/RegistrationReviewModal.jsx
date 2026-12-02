import { useEffect, useState } from 'react';
import { Check, ClipboardCheck, Loader2, StickyNote } from 'lucide-react';
import Modal from '../ui/Modal';
import RegistrationStatusBadge from '../player/RegistrationStatusBadge';
import { ProfileRow } from './ProfileRow';
import RegistrationNotesPanel from './RegistrationNotesPanel';
import { getRegistrationFileUrl } from '../../data/eventsApi';
import { registrationProfiles } from '../../utils/socialProfile';
import { reviewTabs } from '../../utils/registrationReview';

// Everything an organizer checks before deciding, in one place: ID photo(s),
// payment proof, profile links and private notes, with Approve / Deny right
// there. Files are shown as <img> from a signed URL rather than opened
// directly — Storage's Content-Disposition made browsers download them.
// notes: { list, onAdd, onDelete, canDelete } — adds the Notes tab.
export default function RegistrationReviewModal({ registration: r, categoryName, onApprove, onDeny, denyBlockedReason, notes, initialTab, onClose }) {
  const tabs = [
    ...reviewTabs(r),
    ...(notes ? [{ id: 'notes', label: notes.list.length ? `Notes (${notes.list.length})` : 'Notes', icon: StickyNote }] : []),
  ];
  const [activeId, setActiveId] = useState(initialTab || tabs[0]?.id);
  const [urls, setUrls] = useState({});
  const [failed, setFailed] = useState({});
  const active = tabs.find((t) => t.id === activeId) || tabs[0];

  useEffect(() => {
    const field = active?.file;
    if (!field || urls[field] || failed[field]) return;
    let cancelled = false;
    getRegistrationFileUrl(r[field])
      .then((url) => !cancelled && setUrls((prev) => ({ ...prev, [field]: url })))
      .catch(() => !cancelled && setFailed((prev) => ({ ...prev, [field]: true })));
    return () => {
      cancelled = true;
    };
  }, [active?.file, r, urls, failed]);

  const decide = async (fn) => {
    await fn(r);
    onClose();
  };

  const names = `${r.player_name}${r.player2_name ? ` & ${r.player2_name}` : ''}`;

  return (
    <Modal
      open
      onClose={onClose}
      title={tabs.length === 1 && tabs[0].id === 'notes' ? 'Notes' : 'Review registration'}
      icon={tabs.length === 1 && tabs[0].id === 'notes' ? StickyNote : ClipboardCheck}
      maxWidth="max-w-xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate font-semibold text-ink-900">{names}</div>
            <div className="text-xs text-ink-500">{[categoryName, r.club_name].filter(Boolean).join(' · ')}</div>
          </div>
          <RegistrationStatusBadge status={r.status} />
        </div>

        {tabs.length > 1 && (
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={active?.id === t.id}
                onClick={() => setActiveId(t.id)}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-colors ${
                  active?.id === t.id ? 'bg-ink-900 text-white' : 'bg-ink-50 text-ink-600 hover:bg-ink-100'
                }`}
              >
                <t.icon size={13} /> {t.label}
              </button>
            ))}
          </div>
        )}

        <div className={active?.id === 'notes' ? '' : 'min-h-[14rem]'}>
          {!active && <p className="py-10 text-center text-sm text-ink-400">Nothing attached to this registration.</p>}
          {active?.file &&
            (urls[active.file] ? (
              <img src={urls[active.file]} alt={active.label} className="max-h-[48vh] w-full rounded-xl border border-ink-100 bg-ink-50 object-contain" />
            ) : failed[active.file] ? (
              <p className="py-10 text-center text-sm text-rose-600">Couldn&apos;t load this file. Try again in a moment.</p>
            ) : (
              <div className="flex h-56 items-center justify-center rounded-xl bg-ink-50 text-ink-400">
                <Loader2 size={18} className="animate-spin" />
              </div>
            ))}
          {active?.id === 'payment' && !active.file && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-6 text-center text-sm text-amber-900">
              <p className="font-semibold">No payment yet — waiting-list entry</p>
              <p className="mt-1 text-xs">If you approve this player, collect the registration fee from them directly.</p>
            </div>
          )}
          {active?.id === 'links' && (
            <div className="flex flex-col gap-2.5">
              {registrationProfiles(r).map((p) => (
                <ProfileRow key={p.label} {...p} />
              ))}
              <p className="text-[11px] text-ink-400">Players were asked to keep these profiles public. A private profile may only show a name and photo.</p>
            </div>
          )}
          {active?.id === 'notes' && (
            <RegistrationNotesPanel
              notes={notes.list}
              onAdd={notes.onAdd}
              onDelete={notes.onDelete}
              canDelete={notes.canDelete}
              autoFocus={initialTab === 'notes'}
            />
          )}
        </div>

        {(onApprove || onDeny) && (
          <div className="sticky bottom-0 -mx-6 -mb-6 flex justify-end gap-2 rounded-b-3xl border-t border-ink-100 bg-white px-6 py-4">
            {onDeny && (
              <button
                onClick={() => decide(onDeny)}
                disabled={Boolean(denyBlockedReason)}
                title={denyBlockedReason || undefined}
                className="press-scale rounded-full px-4 py-2 text-sm font-bold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Deny
              </button>
            )}
            {onApprove && (
              <button
                onClick={() => decide(onApprove)}
                className="press-scale flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm hover:bg-brand-700"
              >
                <Check size={15} /> Approve
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

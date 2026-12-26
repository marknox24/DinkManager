import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeftRight,
  Check,
  ChevronDown,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Lock,
  LockOpen,
  Clock,
  ListOrdered,
  Pencil,
  QrCode,
  RotateCcw,
  XCircle,
  Search,
  Shuffle,
  StickyNote,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  createRegistration,
  createRegistrationsBulk,
  deleteRegistration,
  listActivity,
  listCategories,
  listRegistrations,
  updateCategory,
  refundRegistration,
  updateRegistration,
  updateRegistrationStatus,
} from '../../../data/eventsApi';
import { getBracketAssignmentsForEvent } from '../../../data/bracketsApi';
import { listTransfersSafe } from '../../../data/transfersApi';
import { addRegistrationNote, deleteRegistrationNote, listRegistrationNotesSafe } from '../../../data/notesApi';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { useConfirm } from '../../../context/ConfirmContext';
import { useEventAccess } from '../../../context/EventAccessContext';
import { useOfflineSync } from '../../../context/OfflineSyncContext';
import { useOnlineOnlyGuard } from '../../../hooks/useConnectivity';
import { isOnline } from '../../../lib/connectivity';
import { readWithFallback, TRANSIENT_RETRY_DELAYS_MS } from '../../../lib/offlineRead';
import { cacheCategories, getCachedCategories, cacheRegistrations, getCachedRegistrations } from '../../../hooks/useOfflineCache';
import EventWorkspaceLayout from '../../../components/organizer/EventWorkspaceLayout';
import ConnectionStatusPill from '../../../components/organizer/ConnectionStatusPill';
import DateRangePicker from '../../../components/ui/DateRangePicker';
import { toLocalYmd } from '../../../utils/format';
import EditRegistrationModal from '../../../components/organizer/EditRegistrationModal';
import RegistrationReviewModal from '../../../components/organizer/RegistrationReviewModal';
import RowActionsMenu from '../../../components/organizer/RowActionsMenu';
import { needsPaymentNote, reviewSummary } from '../../../utils/registrationReview';
import AddPlayerModal from '../../../components/organizer/AddPlayerModal';
import TransferBadge from '../../../components/organizer/TransferBadge';
import TransferPlayerModal from '../../../components/organizer/TransferPlayerModal';
import RefundRegistrationModal from '../../../components/organizer/RefundRegistrationModal';
import { refundLine } from '../../../utils/refunds';
import { offeredShirtSizes, shirtSizeLine, tallyShirtSizes } from '../../../utils/shirtSizes';
import { usesPlacementDraw } from '../../../utils/placementDraw';
import { genderShort, isTeamEvent, normalizeRoster, rosterShortfall } from '../../../utils/teamRoster';
import ShirtSizeTally from '../../../components/organizer/ShirtSizeTally';
import RegistrationStatusBadge, { STATUS_LABELS } from '../../../components/player/RegistrationStatusBadge';
import { PLAN_LIMITS } from '../../../data/plans';
import Select from '../../../components/ui/Select';
import { formatRating, ratingBands, ratingOf } from '../../../utils/partnerDraw';
import { entryLevels, levelsOfEntry, playerLevel, toneFor } from '../../../utils/partnerLevels';
import { LoadingBlock } from '../../../components/ui/LoadingScreen';

// Lazy: both pull in xlsx/jspdf (via utils/excel.js and utils/pdf.js), which
// together are several hundred KB — no reason to fetch that until the
// organizer actually opens one of these modals.
const ImportPlayersModal = lazy(() => import('../../../components/organizer/ImportPlayersModal'));
const DownloadRegistrationsModal = lazy(() => import('../../../components/organizer/DownloadRegistrationsModal'));

// Explicit order (not Object.entries(STATUS_LABELS), whose insertion order
// puts "approved" before "waitlisted") — Pending -> Confirmed -> Waitlisted
// -> Rejected reads as a natural progression, same order used on the
// player dashboard's own status filter chips.
const STATUS_FILTERS = [
  ['all', 'All'],
  ['pending', STATUS_LABELS.pending],
  ['approved', STATUS_LABELS.approved],
  ['waitlisted', STATUS_LABELS.waitlisted],
  ['denied', STATUS_LABELS.denied],
  ['refunded', STATUS_LABELS.refunded],
];

// Tooltip text for the check-in dots below — the dots carry the at-a-glance
// signal, this is just what shows up on hover for the exact detail.
function checkinTitle(r) {
  const p1 = Boolean(r.player1_checked_in_at);
  const p2 = Boolean(r.player2_checked_in_at);
  if (!r.player2_name) return p1 ? 'Checked in' : 'Not checked in yet';
  if (p1 && p2) return 'Both checked in';
  if (p1) return `${r.player_name} checked in — waiting on ${r.player2_name}`;
  if (p2) return `${r.player2_name} checked in — waiting on ${r.player_name}`;
  return 'Not checked in yet';
}

// One collapsible card per category. `catRegs` is every registration in this
// category (used for the header's counts/plan-limit math, which must stay
// accurate regardless of the active filter); `visibleRegs` is what the table
// actually renders. `isCollapsed` already accounts for the "a filter/search
// is active" override — the caller decides that, this component just draws
// whatever it's told.
function CategorySection({
  cat,
  catRegs,
  visibleRegs,
  approved,
  capTone,
  playerCap,
  planLabel,
  isCollapsed,
  onToggle,
  onDrawBrackets,
  onToggleRegistration,
  bracketAssignments,
  onApprove,
  onDeny,
  onRefund,
  onSetStatus,
  onReview,
  notesByReg,
  onEdit,
  onRemove,
  transfersByReg,
  onTransfer,
  isFiltering,
}) {
  // Random partner categories list players one by one, with their rating and
  // (once drawn) their partner. Sort by rating / show one rating band.
  const randomPartner = Boolean(cat.random_partner);
  const teamEvent = isTeamEvent(cat);
  const [ratingSort, setRatingSort] = useState(false);
  const [band, setBand] = useState('all');
  // Skill levels (Category editor, doubles): a coloured tag on each
  // player and a filter, so the organizer sees who plays at which level.
  const levels = useMemo(() => entryLevels(cat), [cat]);
  const [levelFilter, setLevelFilter] = useState('all');
  const levelCounts = useMemo(() => {
    const counts = new Map();
    for (const r of catRegs) {
      for (const name of levelsOfEntry(r, levels)) counts.set(name, (counts.get(name) || 0) + 1);
    }
    return counts;
  }, [catRegs, levels]);
  const partnerName = useMemo(() => new Map(catRegs.map((r) => [r.id, r.player_name])), [catRegs]);
  const bands = useMemo(() => (randomPartner ? ratingBands(catRegs).map(([k]) => k) : []), [randomPartner, catRegs]);
  const shownRegs = useMemo(() => {
    let list = randomPartner && band !== 'all' ? visibleRegs.filter((r) => ratingBands([r])[0][0] === band) : visibleRegs;
    // A pair shows when either player is on the level.
    if (levels.length && levelFilter !== 'all') list = list.filter((r) => levelsOfEntry(r, levels).includes(levelFilter));
    if (randomPartner && ratingSort) list = [...list].sort((a, b) => (ratingOf(b) ?? -1) - (ratingOf(a) ?? -1));
    return list;
  }, [randomPartner, visibleRegs, band, ratingSort, levels, levelFilter]);
  const pairedCount = randomPartner ? catRegs.filter((r) => r.partner_order != null).length : 0;
  return (
    <div className="overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-sm">
      <div className="flex flex-col gap-2.5 border-b border-ink-100 bg-ink-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5">
        <button type="button" onClick={onToggle} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-left">
          <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform duration-300 ease-out ${isCollapsed ? '' : 'rotate-180'}`} />
          <span className="font-display text-sm font-bold text-ink-800">{cat.name}</span>
          <span className="whitespace-nowrap rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-ink-500 ring-1 ring-ink-200">
            {catRegs.length} registered
            {cat.max_slots ? ` · max ${cat.max_slots}` : ''}
          </span>
          {randomPartner && (
            <span className="flex items-center gap-1 whitespace-nowrap rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 ring-1 ring-brand-200">
              <Shuffle size={11} /> Random partner{pairedCount ? ` · ${pairedCount / 2} pairs drawn` : ' · partners not drawn yet'}
            </span>
          )}
          {playerCap != null && (
            <span
              title={approved > playerCap ? `Over this event's ${planLabel} limit — added before the limit was enforced` : undefined}
              className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${capTone}`}
            >
              {approved} approved · plan limit {playerCap}
            </span>
          )}
          {cat.registration_closed && (
            <span className="whitespace-nowrap rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 ring-1 ring-violet-200">
              Registration closed · waiting list only
            </span>
          )}
        </button>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {onToggleRegistration && (
            <button
              onClick={onToggleRegistration}
              title={cat.registration_closed ? 'Reopen registration for this category' : 'Close registration — new players can only join the waiting list'}
              className={`press-scale flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[11px] font-bold ring-1 ${
                cat.registration_closed
                  ? 'bg-white text-ink-600 ring-ink-200 hover:bg-ink-50'
                  : 'bg-white text-violet-700 ring-violet-200 hover:bg-violet-50'
              }`}
            >
              {cat.registration_closed ? <LockOpen size={12} /> : <Lock size={12} />}
              {cat.registration_closed ? 'Reopen registration' : 'Close registration'}
            </button>
          )}
          <button
            onClick={onDrawBrackets}
            className="press-scale flex items-center gap-1.5 whitespace-nowrap rounded-full bg-brand-50 px-3 py-1.5 text-[11px] font-bold text-brand-700 hover:bg-brand-100"
          >
            <Shuffle size={12} /> {randomPartner && !pairedCount ? 'Draw partners' : usesPlacementDraw(cat) ? 'Draw placement round' : 'Draw brackets'}
          </button>
        </div>
      </div>
      {(randomPartner || levels.length > 0) && !isCollapsed && catRegs.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-2 text-xs sm:px-5">
          {levels.length > 0 && (
            <>
              <span className="font-semibold text-ink-500">Level</span>
              <Select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value)}
                className="h-8 rounded-full border border-ink-200 bg-white pl-3 text-xs font-semibold text-ink-700 focus:border-brand-400 focus:outline-none"
                aria-label="Show one skill level"
              >
                <option value="all">All levels ({[...levelCounts.values()].reduce((sum, n) => sum + n, 0)})</option>
                {levels.map((l) => (
                  <option key={l.name} value={l.name}>
                    {l.name} ({levelCounts.get(l.name) || 0})
                  </option>
                ))}
                {levelCounts.get('') > 0 && <option value="">No level yet ({levelCounts.get('')})</option>}
              </Select>
            </>
          )}
          {randomPartner && (
            <>
              <span className="font-semibold text-ink-500">Rating</span>
              <Select value={band} onChange={(e) => setBand(e.target.value)} className="h-8 rounded-full border border-ink-200 bg-white pl-3 text-xs font-semibold text-ink-700 focus:border-brand-400 focus:outline-none" aria-label="Show rating band">
                <option value="all">All ratings</option>
                {bands.map((b) => (
                  <option key={b} value={b}>
                    {b === 'Unrated' ? 'Unrated' : `${b} – ${(Number(b) + 0.49).toFixed(2)}`}
                  </option>
                ))}
              </Select>
              <button
                type="button"
                onClick={() => setRatingSort((v) => !v)}
                aria-pressed={ratingSort}
                className={`press-scale rounded-full px-3 py-1.5 font-bold ring-1 ${ratingSort ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-200 hover:bg-ink-50'}`}
              >
                Highest rating first
              </button>
            </>
          )}
        </div>
      )}
      <div className="grid transition-[grid-template-rows] duration-300 ease-out" style={{ gridTemplateRows: isCollapsed ? '0fr' : '1fr' }}>
        <div className="overflow-hidden">
          {catRegs.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-ink-400">No registrations yet.</div>
          ) : shownRegs.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-ink-400">
              No registrations match your {isFiltering ? 'search or filter' : 'filter'}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              {/* On a phone the Club, Status and Actions columns fold into the
                  Player cell, so the profile link, ID photos and Approve/Deny
                  are all on screen without scrolling sideways. */}
              <table className="w-full text-sm sm:min-w-[560px]">
                <thead>
                  <tr className="border-b border-ink-100 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                    <th className="px-4 py-2.5 text-left">Player</th>
                    <th className="hidden px-4 py-2.5 text-left 2xl:table-cell">Club</th>
                    <th className="hidden px-4 py-2.5 text-left sm:table-cell">Status</th>
                    <th className="hidden px-4 py-2.5 text-right sm:table-cell">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {shownRegs.map((r) => {
                    const status = (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <RegistrationStatusBadge status={r.status} />
                        {needsPaymentNote(r) && (
                          <span
                            title="Waiting-list entry — collect the fee directly if you approve"
                            className="whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 ring-1 ring-amber-200"
                          >
                            No payment yet
                          </span>
                        )}
                        {transfersByReg[r.id]?.to_category_id === r.category_id && (
                          <TransferBadge
                            title={`Transferred from ${transfersByReg[r.id].from_category}${transfersByReg[r.id].from_bracket ? ` · Bracket ${transfersByReg[r.id].from_bracket}` : ''}`}
                          />
                        )}
                        {bracketAssignments[r.id] && (
                          <span
                            title={`Bracket ${bracketAssignments[r.id]}`}
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-100 text-[10px] font-bold text-violet-700"
                          >
                            {bracketAssignments[r.id]}
                          </span>
                        )}
                        {r.status === 'approved' &&
                          (r.player2_name ? (
                            <span title={checkinTitle(r)} className="flex shrink-0 items-center gap-0.5">
                              <span className={`h-2.5 w-2.5 rounded-full transition-colors duration-200 ${r.player1_checked_in_at ? 'bg-brand-600' : 'bg-ink-200'}`} />
                              <span className={`h-2.5 w-2.5 rounded-full transition-colors duration-200 ${r.player2_checked_in_at ? 'bg-brand-600' : 'bg-ink-200'}`} />
                            </span>
                          ) : (
                            <QrCode
                              size={14}
                              title={checkinTitle(r)}
                              className={`shrink-0 transition-colors duration-200 ${r.player1_checked_in_at ? 'text-brand-600' : 'text-ink-200'}`}
                            />
                          ))}
                      </div>
                    );
                    const inBracket = bracketAssignments[r.id] ? 'Already placed in a bracket — remove them from the bracket first' : null;
                    const summary = reviewSummary(r);
                    const regNotes = notesByReg[r.id] || [];
                    const menuItems = [
                      { label: regNotes.length ? `Notes (${regNotes.length})` : 'Add note', icon: StickyNote, onClick: () => onReview(r, 'notes') },
                      { label: 'Edit details', icon: Pencil, onClick: () => onEdit(r) },
                      // A player with a drawn partner moves with Edit details (which
                      // leaves the pair); Transfer would split a team's matches.
                      ...(onTransfer && r.status === 'approved' && !r.partner_registration_id
                        ? [{ label: 'Transfer category', icon: ArrowLeftRight, onClick: () => onTransfer(r) }]
                        : []),
                      // Any status can be changed to any other (e.g. a refund made by
                      // mistake goes back to Pending or Waitlisted). Approve and Deny
                      // stay as row buttons; taking a placed team out of play waits
                      // until they're removed from the bracket.
                      ...(r.status !== 'pending'
                        ? [{ label: 'Move to Pending', icon: Clock, onClick: () => onSetStatus(r, 'pending'), disabledReason: r.status === 'approved' ? inBracket : null, divider: true }]
                        : []),
                      ...(r.status !== 'waitlisted'
                        ? [{ label: 'Move to Waiting list', icon: ListOrdered, onClick: () => onSetStatus(r, 'waitlisted'), disabledReason: r.status === 'approved' ? inBracket : null, divider: r.status === 'pending' }]
                        : []),
                      ...(r.status === 'refunded' ? [{ label: 'Reject', icon: XCircle, onClick: () => onSetStatus(r, 'denied') }] : []),
                      ...(r.status !== 'refunded' ? [{ label: 'Mark refunded', icon: RotateCcw, onClick: () => onRefund(r), disabledReason: inBracket }] : []),
                      { label: 'Remove', icon: Trash2, onClick: () => onRemove(r), danger: true, divider: true, disabledReason: inBracket },
                    ];
                    const actions = (
                      <>
                        {r.status !== 'approved' && (
                          <button
                            onClick={() => onApprove(r)}
                            className="press-scale flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-brand-50 px-3.5 text-xs font-bold text-brand-700 hover:bg-brand-100"
                          >
                            <Check size={14} /> Approve
                          </button>
                        )}
                        {r.status !== 'denied' && r.status !== 'refunded' && (
                          <button
                            onClick={() => onDeny(r)}
                            disabled={Boolean(inBracket)}
                            title={inBracket || undefined}
                            className="press-scale flex h-9 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-bold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
                          >
                            Deny
                          </button>
                        )}
                        {(summary.count > 0 || needsPaymentNote(r)) && (
                          <button
                            onClick={() => onReview(r)}
                            title={summary.title}
                            className="press-scale flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full pl-3.5 pr-2 text-xs font-bold text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50"
                          >
                            <ClipboardCheck size={14} /> Review
                            {summary.count > 0 && (
                              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-ink-100 px-1.5 text-[10px] text-ink-600">{summary.count}</span>
                            )}
                          </button>
                        )}
                        <RowActionsMenu items={menuItems} />
                      </>
                    );
                    return (
                      <tr key={r.id} className="border-b border-ink-50">
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-ink-800">
                            {levels.length > 0 && r.player2_name ? (
                              // A pair: each player's level right after their name.
                              <>
                                <span className="inline-flex flex-wrap items-center gap-x-1.5">
                                  {r.player_name} <LevelChip levels={levels} name={levelsOfEntry(r, levels)[0]} />
                                </span>
                                <span className="inline-flex flex-wrap items-center gap-x-1.5">
                                  &amp; {r.player2_name} <LevelChip levels={levels} name={levelsOfEntry(r, levels)[1]} />
                                </span>
                              </>
                            ) : (
                              <>
                                <span>
                                  {r.player_name}
                                  {r.player2_name ? ` & ${r.player2_name}` : ''}
                                </span>
                                {levels.length > 0 && <LevelChip levels={levels} name={playerLevel(r, levels)} />}
                              </>
                            )}
                            {randomPartner && ratingOf(r) != null && (
                              <span className="rounded-full bg-ink-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-ink-600" title="Rating">
                                {formatRating(r.player_rating)}
                              </span>
                            )}
                          </div>
                          {teamEvent && <RosterLine roster={r.roster} />}
                          {randomPartner && r.partner_registration_id && partnerName.get(r.partner_registration_id) && (
                            <div className="flex items-center gap-1 text-xs font-semibold text-brand-700">
                              <Users size={11} className="shrink-0" /> Partner: {partnerName.get(r.partner_registration_id)}
                            </div>
                          )}
                          {(r.player_email || r.phone) && (
                            <div className="break-words text-xs text-ink-400">{[r.player_email, r.phone].filter(Boolean).join(' · ')}</div>
                          )}
                          {r.address && <div className="text-xs text-ink-400">{r.address}</div>}
                          {r.club_name && <div className="text-xs text-ink-500 2xl:hidden">{r.club_name}</div>}
                          {shirtSizeLine(r) && <div className="text-xs text-ink-500">T-shirt: {shirtSizeLine(r)}</div>}
                          {r.refunded_at && refundLine(r, cat.fee_currency) && (
                            <div className={`mt-1 flex items-center gap-1 text-xs ${r.status === 'refunded' ? 'font-semibold text-slate-600' : 'text-ink-400'}`}>
                              <RotateCcw size={11} className="shrink-0" /> {r.status === 'refunded' ? 'Refunded' : 'Previously refunded'} {refundLine(r, cat.fee_currency)}
                            </div>
                          )}
                          {regNotes.length > 0 && (
                            <button
                              type="button"
                              onClick={() => onReview(r, 'notes')}
                              title={`${regNotes[0].author_name || 'Staff'}: ${regNotes[0].body}`}
                              className="mt-1.5 flex max-w-full items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-left text-xs text-amber-900 ring-1 ring-amber-200 transition-colors hover:bg-amber-100"
                            >
                              <StickyNote size={12} className="mt-0.5 shrink-0 text-amber-600" />
                              <span className="line-clamp-2 min-w-0 break-words">{regNotes[0].body}</span>
                              {regNotes.length > 1 && <span className="shrink-0 font-bold text-amber-700">+{regNotes.length - 1}</span>}
                            </button>
                          )}
                          <div className="sm:hidden">
                            <div className="mt-2">{status}</div>
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">{actions}</div>
                          </div>
                        </td>
                        <td className="hidden px-4 py-2.5 text-ink-600 2xl:table-cell">{r.club_name || '—'}</td>
                        <td className="hidden px-4 py-2.5 sm:table-cell">{status}</td>
                        <td className="hidden px-4 py-2.5 sm:table-cell">
                          <div className="flex items-center justify-end gap-1.5">{actions}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function RegistrationsPage() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const { event, isOwner, can } = useEventAccess();
  const { user } = useAuth();
  const { reconnectToken } = useOfflineSync();
  const blockIfOffline = useOnlineOnlyGuard();

  const [categories, setCategories] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [activity, setActivity] = useState([]);
  const [editingReg, setEditingReg] = useState(null);
  const [bracketAssignments, setBracketAssignments] = useState({});
  const [transfersByReg, setTransfersByReg] = useState({});
  const [transferReg, setTransferReg] = useState(null);
  const [refundReg, setRefundReg] = useState(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [reviewing, setReviewing] = useState(null); // { id, tab }
  const [notesByReg, setNotesByReg] = useState({});
  const [collapsedCategoryIds, setCollapsedCategoryIds] = useState(() => new Set());
  const [statusFilter, setStatusFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [dateRange, setDateRange] = useState({ from: null, to: null });
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const [{ data: cats, source, error }, { data: regs }] = await Promise.all([
      readWithFallback({
        live: () => listCategories(eventId),
        readCache: () => getCachedCategories(eventId),
        writeCache: (data) => cacheCategories(eventId, data),
        retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
      }),
      readWithFallback({
        live: () => listRegistrations(eventId),
        readCache: () => getCachedRegistrations(eventId),
        writeCache: (data) => cacheRegistrations(eventId, data),
        retryDelaysMs: TRANSIENT_RETRY_DELAYS_MS,
      }),
    ]);
    if (source === 'none') {
      pushToast(error?.message, 'error');
      return;
    }
    setCategories(cats || []);
    setRegistrations(regs || []);
    // Activity log and bracket assignments have no offline dataset — online
    // only, silently empty otherwise (there's nothing stale worth showing
    // for either: activity is a live feed, and assignments are consulted
    // only to block deleting a category with drawn brackets, which is
    // itself an online-only action).
    if (isOnline()) {
      try {
        const act = await listActivity(eventId);
        setActivity(act);
        const [assignments, transfers, notes] = await Promise.all([
          getBracketAssignmentsForEvent((cats || []).map((c) => c.id)),
          listTransfersSafe(eventId),
          listRegistrationNotesSafe(eventId),
        ]);
        setBracketAssignments(assignments);
        setNotesByReg(notes);
        // Newest first, so the first one seen per registration is current.
        const byReg = {};
        transfers.forEach((t) => {
          if (t.registration_id && !byReg[t.registration_id]) byReg[t.registration_id] = t;
        });
        setTransfersByReg(byReg);
      } catch (e) {
        pushToast(e.message, 'error');
      }
    }
    setLoaded(true);
  }, [eventId, pushToast]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Reload once a reconnect-triggered drain has settled (see
  // OfflineSyncContext's reconnectToken).
  useEffect(() => {
    if (reconnectToken) reload();
  }, [reconnectToken, reload]);

  const isLocked = event?.status === 'finished';
  const blockIfLocked = () => {
    if (!isLocked) return false;
    pushToast('This event is finished and locked — registrations can no longer be edited.', 'error');
    return true;
  };

  // Moving someone out of a drawn bracket rewrites brackets and matches, so
  // it takes the same permission as redrawing them.
  const canTransfer = (isOwner || can('redraw_brackets')) && !isLocked;
  const openTransfer = (r) => {
    if (blockIfOffline()) return;
    setTransferReg(r);
  };

  // Shared by every plan-limit block on this page — offers "Upgrade Event"
  // (lands on this event's Settings page with the Upgrade Plan modal open)
  // or "Cancel", instead of a dead-end error.
  const promptUpgrade = async (title, message) => {
    const go = await confirm({ title, message, confirmLabel: 'Upgrade Event', danger: false });
    if (go) navigate(`/events/${eventId}/settings?upgrade=1`);
  };

  const playerCap = event?.entitlement_players_per_category;
  const planLabel = PLAN_LIMITS[event?.plan]?.label ?? 'Free Trial';
  const playerLimitMessage = `Your ${planLabel} plan allows up to ${playerCap} players/pairs per category for this event.`;
  const canImport = Boolean(event?.entitlement_csv_import);

  const approvedCount = (categoryId) => registrations.filter((r) => r.category_id === categoryId && r.status === 'approved').length;

  // Approved players/pairs a category can still take under this event's
  // plan (null = unlimited). Every path that creates an approved
  // registration — Approve, Add player, Import Excel — must check this:
  // manual add and import both insert straight as 'approved', so checking
  // only on the Approve button is what let a Free Trial event reach 33.
  // The database enforces the same cap (enforce_player_entitlement in
  // schema.sql); this just stops early with an upgrade prompt instead.
  // A random partner category counts solo players, two to an entry, so it
  // takes twice the plan's players/pairs number (same rule in the database).
  const capFor = (categoryId) => (playerCap == null ? null : categories.find((c) => c.id === categoryId)?.random_partner ? playerCap * 2 : playerCap);
  const remainingSlots = (categoryId) => (playerCap == null ? null : Math.max(0, capFor(categoryId) - approvedCount(categoryId)));

  const setStatus = async (reg, status) => {
    if (blockIfLocked() || blockIfOffline()) return;
    if (status === 'approved' && remainingSlots(reg.category_id) === 0) {
      await promptUpgrade('Player limit reached', playerLimitMessage);
      return;
    }
    try {
      await updateRegistrationStatus(reg.id, status);
      setRegistrations((prev) => prev.map((r) => (r.id === reg.id ? { ...r, status } : r)));
      const act = await listActivity(eventId);
      setActivity(act);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const openRefund = (reg) => {
    if (blockIfLocked() || blockIfOffline()) return;
    setRefundReg(reg);
  };

  const confirmRefund = async ({ amount, note }) => {
    const reg = refundReg;
    try {
      const saved = await refundRegistration(reg.id, { amount, note });
      setRegistrations((prev) => prev.map((r) => (r.id === reg.id ? { ...r, ...saved } : r)));
      setRefundReg(null);
      pushToast(`${reg.player_name}${reg.player2_name ? ` & ${reg.player2_name}` : ''} marked refunded`, 'success');
      setActivity(await listActivity(eventId));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  // Changing a category needs Edit event (categories_update_owner), so staff
  // with only Registrations don't get a toggle the database would refuse.
  // Notes stay editable after the event is finished (a refund or a late
  // balance still gets written down); only being online is required.
  const addNote = async (reg, body) => {
    if (blockIfOffline()) throw new Error('offline');
    try {
      const note = await addRegistrationNote(reg.id, body);
      setNotesByReg((prev) => ({ ...prev, [reg.id]: [note, ...(prev[reg.id] || [])] }));
    } catch (e) {
      pushToast(e.message, 'error');
      throw e;
    }
  };

  const removeNote = async (note) => {
    if (blockIfOffline()) return;
    const ok = await confirm({ title: 'Delete this note?', message: `“${note.body.slice(0, 120)}${note.body.length > 120 ? '…' : ''}”`, confirmLabel: 'Delete note' });
    if (!ok) return;
    try {
      await deleteRegistrationNote(note.id);
      setNotesByReg((prev) => ({ ...prev, [note.registration_id]: (prev[note.registration_id] || []).filter((n) => n.id !== note.id) }));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const reviewingReg = reviewing ? registrations.find((r) => r.id === reviewing.id) : null;

  const canToggleRegistration = (isOwner || can('edit_event')) && !isLocked;
  const toggleRegistrationClosed = async (cat) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const closed = !cat.registration_closed;
    try {
      await updateCategory(cat.id, { registration_closed: closed });
      setCategories((prev) => prev.map((c) => (c.id === cat.id ? { ...c, registration_closed: closed } : c)));
      pushToast(closed ? `${cat.name}: registration closed — new players join the waiting list` : `${cat.name}: registration reopened`, 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const removeRegistration = async (reg) => {
    if (blockIfLocked() || blockIfOffline()) return;
    const ok = await confirm({ title: `Remove ${reg.player_name}?`, message: 'This permanently deletes their registration — useful for accidental duplicates.', confirmLabel: 'Remove' });
    if (!ok) return;
    try {
      await deleteRegistration(reg.id);
      setRegistrations((prev) => prev.filter((r) => r.id !== reg.id));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const toggleCategory = (categoryId) => {
    setCollapsedCategoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  };

  const saveEdit = async (patch) => {
    if (blockIfLocked() || blockIfOffline()) return;
    // Moving an approved player takes a slot in the destination category.
    const movingApproved = editingReg.status === 'approved' && patch.category_id !== editingReg.category_id;
    if (movingApproved && remainingSlots(patch.category_id) === 0) {
      await promptUpgrade('Player limit reached', `That category is already full. ${playerLimitMessage}`);
      return;
    }
    try {
      const moved = patch.category_id !== editingReg.category_id;
      const updated = await updateRegistration(editingReg.id, patch);
      setRegistrations((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      pushToast(moved ? 'Registration updated and moved to the new category' : 'Registration updated', 'success');
      setEditingReg(null);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  // Throwing (rather than returning) keeps AddPlayerModal open with the
  // organizer's typed-in names intact if they cancel the upgrade prompt.
  const handleAddPlayer = async (payload) => {
    if (blockIfLocked()) throw new Error('This event is finished and locked.');
    if (blockIfOffline()) throw new Error('This change needs a connection.');
    if (remainingSlots(payload.category_id) === 0) {
      await promptUpgrade('Player limit reached', playerLimitMessage);
      throw new Error('Player limit reached');
    }
    try {
      await createRegistration({ event_id: eventId, ...payload });
      await reload();
    } catch (e) {
      pushToast(e.message, 'error');
      throw e;
    }
  };

  // All-or-nothing: a file that doesn't fit the category's remaining room is
  // rejected whole rather than silently importing only the first N rows.
  const handleImportPlayers = async (categoryId, rows) => {
    if (blockIfLocked()) throw new Error('This event is finished and locked.');
    if (blockIfOffline()) throw new Error('This change needs a connection.');
    if (!canImport) {
      await promptUpgrade('Excel import not included', `Importing players from Excel isn't included in the ${planLabel} plan.`);
      throw new Error('Excel import not included');
    }
    const remaining = remainingSlots(categoryId);
    if (remaining != null && rows.length > remaining) {
      await promptUpgrade(
        'Player limit reached',
        remaining === 0
          ? playerLimitMessage
          : `This file has ${rows.length} players/pairs, but this category only has room for ${remaining} more — ${playerLimitMessage}`
      );
      throw new Error('Player limit reached');
    }
    try {
      await createRegistrationsBulk(
        rows.map((r) => ({
          event_id: eventId,
          category_id: categoryId,
          player_name: r.player1,
          player2_name: r.player2 || null,
          club_name: r.club || null,
          player_email: r.email || null,
          phone: r.phone || null,
        }))
      );
      pushToast(`${rows.length} player${rows.length > 1 ? 's' : ''} imported`, 'success');
      await reload();
    } catch (e) {
      pushToast(e.message, 'error');
      throw e;
    }
  };

  // Local-date bucket of when the player registered — the same helper the
  // picker uses, so a late-evening registration never shifts to the next
  // day (as it would via the UTC date).
  const inDateRange = (r) => {
    if (!dateRange.from) return true;
    const ymd = toLocalYmd(new Date(r.created_at));
    return ymd >= dateRange.from && ymd <= dateRange.to;
  };

  // Status pill counts follow the chosen date range (but not the status/name
  // filters themselves, as before) so "Pending (3)" means pending within it.
  const statusCounts = useMemo(() => {
    const inRange = dateRange.from ? registrations.filter(inDateRange) : registrations;
    const counts = { all: inRange.length, pending: 0, approved: 0, waitlisted: 0, denied: 0, refunded: 0 };
    inRange.forEach((r) => {
      if (counts[r.status] != null) counts[r.status] += 1;
    });
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registrations, dateRange]);

  const isFiltering = statusFilter !== 'all' || query.trim() !== '' || Boolean(dateRange.from);

  const matchesFilters = (r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (!inDateRange(r)) return false;
    const q = query.trim().toLowerCase();
    // Either player of a doubles team (or "Ana & Ben" typed as shown).
    if (q) {
      const names = [r.player_name, r.player2_name].filter(Boolean).map((n) => n.toLowerCase());
      if (!names.some((n) => n.includes(q)) && !names.join(' & ').includes(q)) return false;
    }
    return true;
  };

  return (
    <EventWorkspaceLayout event={event}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold text-ink-900">Registrations</h1>
            <ConnectionStatusPill />
          </div>
          <p className="text-sm text-ink-500">Approve players and follow activity for this event</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDownloadModalOpen(true)}
            disabled={categories.length === 0}
            className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-600 transition hover:bg-ink-100 disabled:opacity-50"
          >
            <Download size={14} /> Download
          </button>
          {/* Not included in Free Trial: shown locked and muted, and clicking
              offers the upgrade instead of opening the import modal. */}
          <button
            onClick={() =>
              canImport
                ? setImportModalOpen(true)
                : promptUpgrade('Excel import not included', `Importing players from Excel isn't included in the ${planLabel} plan. Upgrade this event to any paid plan to use it.`)
            }
            disabled={categories.length === 0}
            title={canImport ? undefined : `Not included in ${planLabel}`}
            className={`flex items-center gap-1.5 rounded-full border border-ink-200 px-3.5 py-2 text-xs font-bold transition disabled:opacity-50 ${
              canImport ? 'bg-white text-ink-600 hover:bg-ink-100' : 'bg-ink-50 text-ink-400 hover:bg-ink-100'
            }`}
          >
            {canImport ? <FileSpreadsheet size={14} /> : <Lock size={14} />} Import Excel
          </button>
          <button
            onClick={() => setAddModalOpen(true)}
            disabled={categories.length === 0}
            className="flex items-center gap-1.5 rounded-full bg-brand-600 px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
          >
            <UserPlus size={14} /> Add player
          </button>
        </div>
      </div>

      {!loaded ? (
        <LoadingBlock />
      ) : (
        <>
          {event?.ask_shirt_size && <ShirtSizeTally tally={tallyShirtSizes(registrations)} />}

          <div className="relative mb-4">
            <Search size={20} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-ink-300" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a player by name…"
              className="w-full rounded-2xl border-2 border-ink-200 bg-white py-4 pl-14 pr-14 text-base font-semibold text-ink-900 shadow-sm outline-none transition focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                className="absolute right-4 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-300 transition hover:bg-ink-100 hover:text-ink-600"
              >
                <X size={16} />
              </button>
            )}
          </div>

          {/* The date picker sits beside — not inside — the scrolling pill
              row: an overflow-x-auto parent would clip its popover. */}
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-full bg-ink-50 p-1 md:min-w-fit">
              {STATUS_FILTERS.map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setStatusFilter(id)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition ${
                    statusFilter === id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
                  }`}
                >
                  {label} ({statusCounts[id] ?? 0})
                </button>
              ))}
            </div>
            <DateRangePicker value={dateRange} onChange={setDateRange} />
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_320px]">
            <div className="flex flex-col gap-5">
              {categories.map((cat) => {
                const catRegs = registrations.filter((r) => r.category_id === cat.id);
                const visibleRegs = catRegs.filter(matchesFilters);
                const approved = approvedCount(cat.id);
                const cap = capFor(cat.id);
                const capTone =
                  cap == null
                    ? ''
                    : approved > cap
                      ? 'bg-rose-50 text-rose-700 ring-rose-200'
                      : approved === cap
                        ? 'bg-amber-50 text-amber-700 ring-amber-200'
                        : 'bg-white text-ink-500 ring-ink-200';
                return (
                  <CategorySection
                    key={cat.id}
                    cat={cat}
                    catRegs={catRegs}
                    visibleRegs={visibleRegs}
                    approved={approved}
                    capTone={capTone}
                    playerCap={cap}
                    planLabel={planLabel}
                    isFiltering={isFiltering}
                    isCollapsed={!isFiltering && collapsedCategoryIds.has(cat.id)}
                    onToggle={() => toggleCategory(cat.id)}
                    onDrawBrackets={() => navigate(`/events/${eventId}/brackets`, { state: { categoryId: cat.id } })}
                    onToggleRegistration={canToggleRegistration ? () => toggleRegistrationClosed(cat) : null}
                    bracketAssignments={bracketAssignments}
                    onApprove={(r) => setStatus(r, 'approved')}
                    onDeny={(r) => setStatus(r, 'denied')}
                    onRefund={openRefund}
                    onSetStatus={setStatus}
                    onReview={(r, tab) => setReviewing({ id: r.id, tab })}
                    notesByReg={notesByReg}
                    onEdit={setEditingReg}
                    onRemove={removeRegistration}
                    transfersByReg={transfersByReg}
                    onTransfer={canTransfer ? openTransfer : null}
                  />
                );
              })}
              {categories.length === 0 && (
                <div className="rounded-2xl border border-dashed border-ink-200 bg-white py-12 text-center text-sm text-ink-400">
                  Add categories in Edit event before players can register.
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm xl:sticky xl:top-6 xl:h-fit">
              <div className="mb-3 flex items-center gap-2">
                <Activity size={15} className="text-ink-400" />
                <h3 className="font-display text-sm font-bold text-ink-800">Activity feed</h3>
              </div>
              <div className="flex max-h-[500px] flex-col gap-2.5 overflow-y-auto">
                {activity.length === 0 && <p className="text-xs text-ink-400">Nothing yet.</p>}
                {activity.map((a) => (
                  <div key={a.id} className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600">
                    <div>{a.message}</div>
                    <div className="mt-0.5 text-[10px] text-ink-400">{new Date(a.created_at).toLocaleString()}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {editingReg && (
        <EditRegistrationModal
          shirtSizes={event?.ask_shirt_size ? offeredShirtSizes(event) : null}
          registration={editingReg}
          categories={categories}
          inBracket={Boolean(bracketAssignments[editingReg.id])}
          onSave={saveEdit}
          onClose={() => setEditingReg(null)}
        />
      )}

      {transferReg && (
        <TransferPlayerModal
          registrations={registrations}
          categories={categories}
          initialRegistration={transferReg}
          onClose={() => setTransferReg(null)}
          onDone={() => {
            setTransferReg(null);
            reload();
          }}
        />
      )}

      {addModalOpen && (
        <AddPlayerModal
          categories={categories}
          shirtSizes={event?.ask_shirt_size ? offeredShirtSizes(event) : null}
          onAdd={handleAddPlayer}
          onClose={() => setAddModalOpen(false)}
        />
      )}

      {importModalOpen && (
        <Suspense fallback={null}>
          <ImportPlayersModal categories={categories} onImport={handleImportPlayers} onClose={() => setImportModalOpen(false)} />
        </Suspense>
      )}

      {refundReg && (
        <RefundRegistrationModal
          registration={refundReg}
          category={categories.find((c) => c.id === refundReg.category_id)}
          onConfirm={confirmRefund}
          onClose={() => setRefundReg(null)}
        />
      )}

      {downloadModalOpen && (
        <Suspense fallback={null}>
          <DownloadRegistrationsModal
            event={event}
            categories={categories}
            registrations={registrations}
            onClose={() => setDownloadModalOpen(false)}
          />
        </Suspense>
      )}

      {reviewingReg && (
        <RegistrationReviewModal
          key={`${reviewingReg.id}-${reviewing.tab || ''}`}
          registration={reviewingReg}
          categoryName={categories.find((c) => c.id === reviewingReg.category_id)?.name}
          onApprove={reviewingReg.status !== 'approved' ? (r) => setStatus(r, 'approved') : null}
          onDeny={reviewingReg.status !== 'denied' && reviewingReg.status !== 'refunded' ? (r) => setStatus(r, 'denied') : null}
          denyBlockedReason={bracketAssignments[reviewingReg.id] ? 'Already placed in a bracket — remove them from the bracket first' : null}
          notes={{
            list: notesByReg[reviewingReg.id] || [],
            onAdd: (body) => addNote(reviewingReg, body),
            onDelete: removeNote,
            canDelete: (n) => isOwner || n.author_id === user?.id,
          }}
          initialTab={reviewing.tab}
          onClose={() => setReviewing(null)}
        />
      )}
    </EventWorkspaceLayout>
  );
}

// A player's skill level: the level's colour dot plus its
// name (colour is never the only cue). Amber "No level" when they have none.
function LevelChip({ levels, name }) {
  const tone = toneFor(levels, name);
  return (
    <span
      title="Skill level"
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ${
        name ? tone.chip : 'bg-amber-50 text-amber-700 ring-amber-200'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${name ? tone.dot : 'bg-amber-500'}`} aria-hidden="true" />
      {name || 'No level'}
    </span>
  );
}

// Team Event: the team's players as small chips with M / W, and what's still
// missing for a playable team (2 men + 2 women).
function RosterLine({ roster }) {
  const players = normalizeRoster(roster);
  const shortfall = rosterShortfall(players);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {players.map((p, i) => (
        <span key={`${p.name}-${i}`} className="inline-flex items-center gap-1 rounded-full bg-ink-50 px-2 py-0.5 text-[11px] font-semibold text-ink-700 ring-1 ring-ink-100">
          {p.name}
          <span className={`text-[10px] font-extrabold ${p.gender === 'F' ? 'text-rose-600' : 'text-sky-700'}`}>{genderShort(p.gender)}</span>
        </span>
      ))}
      {shortfall && (
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200">{shortfall}</span>
      )}
    </div>
  );
}

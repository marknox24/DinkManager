import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, Circle, Download, RefreshCw, Search, Shirt, UserCheck, Users, X } from 'lucide-react';
import { checkInPlayer, expireCheckin, listCategories, listRegistrations, setShirtClaimed } from '../../../data/eventsApi';
import { isTeamEvent, normalizeRoster } from '../../../utils/teamRoster';
import { shirtItems } from '../../../utils/shirtSizes';
import { findOtherCategoryMatches } from '../../../utils/checkin';
import { useToast } from '../../../context/ToastContext';
import { useConfirm } from '../../../context/ConfirmContext';
import { useEventAccess } from '../../../context/EventAccessContext';
import { useOfflineSync } from '../../../context/OfflineSyncContext';
import { useOnlineOnlyGuard } from '../../../hooks/useConnectivity';
import { readWithFallback, TRANSIENT_RETRY_DELAYS_MS } from '../../../lib/offlineRead';
import { cacheCategories, getCachedCategories, cacheRegistrations, getCachedRegistrations } from '../../../hooks/useOfflineCache';
import EventWorkspaceLayout from '../../../components/organizer/EventWorkspaceLayout';
import ConnectionStatusPill from '../../../components/organizer/ConnectionStatusPill';
import EventCheckinQr from '../../../components/organizer/EventCheckinQr';
import { LoadingBlock } from '../../../components/ui/LoadingScreen';

// The PDF/image export is heavy, so it loads only when someone asks for it.
const DownloadRegistrationsModal = lazy(() => import('../../../components/organizer/DownloadRegistrationsModal'));

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Not checked in' },
  { id: 'done', label: 'Checked in' },
];
// Only when the event hands out T-shirts.
const SHIRT_FILTER = { id: 'shirt', label: 'No shirt yet' };

// Flattens both slots of every approved registration into one player-per-row
// list — check-in tracks individuals, not teams, so counts and search need
// to work at that grain even though doubles register as a pair.
function flattenApprovedPlayers(registrations, categories) {
  const categoryName = (id) => categories.find((c) => c.id === id)?.name || '';
  const entries = [];
  registrations
    .filter((r) => r.status === 'approved')
    .forEach((r) => {
      const team = isTeamEvent(categories.find((c) => c.id === r.category_id));
      const shirts = shirtItems(r, { team });
      entries.push({
        key: `${r.id}-player1`,
        regId: r.id,
        slot: 'player1',
        name: r.player_name,
        partnerName: r.player2_name || null,
        // A Team Event entry checks in as one team; its players help find it.
        members: normalizeRoster(r.roster).map((m) => m.name),
        shirts: team ? shirts : shirts.slice(0, 1),
        team,
        club: r.club_name,
        categoryId: r.category_id,
        categoryName: categoryName(r.category_id),
        checkedIn: Boolean(r.player1_checked_in_at),
        checkedInAt: r.player1_checked_in_at,
      });
      if (r.player2_name) {
        entries.push({
          key: `${r.id}-player2`,
          regId: r.id,
          slot: 'player2',
          name: r.player2_name,
          partnerName: r.player_name,
          shirts: shirts.slice(1),
          club: r.club_name,
          categoryId: r.category_id,
          categoryName: categoryName(r.category_id),
          checkedIn: Boolean(r.player2_checked_in_at),
          checkedInAt: r.player2_checked_in_at,
        });
      }
    });
  return entries;
}

// A player's shirt on the check-in list: the size, and whether it was handed
// out. Tap to mark it, tap again to undo.
function ShirtButton({ shirt, showName, onClick }) {
  const claimed = Boolean(shirt.claimedAt);
  const size = shirt.size || 'No size';
  return (
    <button
      onClick={onClick}
      aria-pressed={claimed}
      aria-label={`${shirt.name}, shirt ${size}: ${claimed ? 'claimed, tap to undo' : 'mark as claimed'}`}
      title={claimed ? `Shirt claimed ${new Date(shirt.claimedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} — click to undo` : 'Mark the shirt as claimed'}
      className={`press-scale inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold ring-1 ${
        claimed ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 hover:bg-emerald-100' : 'bg-white text-ink-600 ring-ink-200 hover:bg-ink-50'
      }`}
    >
      {claimed ? <CheckCircle2 size={13} /> : <Shirt size={13} />}
      {showName && <span className="font-semibold">{shirt.name}</span>}
      <span>{size}</span>
      {claimed && !showName && <span className="hidden font-semibold sm:inline">· Claimed</span>}
    </button>
  );
}

export default function CheckInManagePage() {
  const { eventId } = useParams();
  const { pushToast } = useToast();
  const { event } = useEventAccess();
  const { reconnectToken } = useOfflineSync();
  const blockIfOffline = useOnlineOnlyGuard();
  const confirm = useConfirm();
  const [categories, setCategories] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [listOpen, setListOpen] = useState(false);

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
    setLoaded(true);
  }, [eventId, pushToast]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Reload once a reconnect-triggered drain has settled (see
  // OfflineSyncContext's reconnectToken) — picks up anything checked in
  // from another device while this one was offline.
  useEffect(() => {
    if (reconnectToken) reload();
  }, [reconnectToken, reload]);

  const players = useMemo(() => flattenApprovedPlayers(registrations, categories), [registrations, categories]);

  // After checking someone in (not on undo), look for the same name already
  // registered — and not yet checked in — under a different category in
  // this event, and offer to check them in there too in one go. Name-only
  // matching (see utils/checkin.js) is best-effort, so this never blocks or
  // alters the check-in that was actually clicked.
  const promptOtherCategories = async (entry) => {
    const matches = findOtherCategoryMatches(players, { excludeCategoryId: entry.categoryId, name: entry.name });
    if (matches.length === 0) return;
    const otherNames = [...new Set(matches.map((m) => categories.find((c) => c.id === m.categoryId)?.name).filter(Boolean))];
    const ok = await confirm({
      title: 'Also registered elsewhere',
      message: (
        <>
          We also found <strong className="font-bold text-ink-900">{entry.name}</strong> registered in{' '}
          <strong className="font-bold text-brand-700">{otherNames.join(' and ')}</strong>, not checked in yet. Check them in there too?
        </>
      ),
      confirmLabel: 'Check in',
      danger: false,
    });
    if (!ok) return;
    const results = await Promise.allSettled(matches.map((m) => checkInPlayer(m.regId, m.slot)));
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') {
        setRegistrations((prev) => prev.map((r) => (r.id === matches[i].regId ? { ...r, ...res.value } : r)));
      }
    });
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) pushToast(`Checked in to ${matches.length - failed} of ${matches.length} other categories`, 'error');
    else pushToast(`Checked in to ${matches.length} more ${matches.length === 1 ? 'category' : 'categories'}`, 'success');
  };

  const toggleCheckin = async (entry) => {
    if (blockIfOffline()) return;
    try {
      if (entry.checkedIn) {
        await expireCheckin(entry.regId, entry.slot);
        const field = entry.slot === 'player2' ? 'player2_checked_in_at' : 'player1_checked_in_at';
        setRegistrations((prev) => prev.map((r) => (r.id === entry.regId ? { ...r, [field]: null } : r)));
      } else {
        const updated = await checkInPlayer(entry.regId, entry.slot);
        setRegistrations((prev) => prev.map((r) => (r.id === entry.regId ? { ...r, ...updated } : r)));
        await promptOtherCategories(entry);
      }
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  // One shirt handed out, or taken back if it was marked by mistake.
  const toggleShirt = async (entry, shirt) => {
    if (blockIfOffline()) return;
    try {
      const claimed = await setShirtClaimed(entry.regId, shirt.key, !shirt.claimedAt);
      setRegistrations((prev) => prev.map((r) => (r.id === entry.regId ? { ...r, shirts_claimed: claimed } : r)));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const askShirts = Boolean(event?.ask_shirt_size);
  const shirtTotals = useMemo(() => {
    const all = players.flatMap((p) => p.shirts);
    return { total: all.length, claimed: all.filter((s) => s.claimedAt).length };
  }, [players]);

  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await reload();
    } finally {
      setRefreshing(false);
    }
  };

  // Players check in and claim shirts on their own phones: pick that up when
  // the organizer comes back to this tab.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  const totals = useMemo(() => ({ total: players.length, checkedIn: players.filter((p) => p.checkedIn).length }), [players]);

  const q = query.trim().toLowerCase();

  const sections = useMemo(() => {
    return categories
      .map((cat) => {
        const catPlayers = players.filter((p) => p.categoryId === cat.id);
        const visible = catPlayers.filter((p) => {
          if (q && !p.name.toLowerCase().includes(q) && !p.members?.some((m) => m.toLowerCase().includes(q))) return false;
          if (filter === 'pending' && p.checkedIn) return false;
          if (filter === 'done' && !p.checkedIn) return false;
          if (filter === 'shirt' && !p.shirts.some((s) => !s.claimedAt)) return false;
          return true;
        });
        return {
          category: cat,
          total: catPlayers.length,
          checkedIn: catPlayers.filter((p) => p.checkedIn).length,
          visible,
        };
      })
      .filter((s) => s.total > 0);
  }, [categories, players, q, filter]);

  return (
    <EventWorkspaceLayout event={event}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold text-ink-900">Check-in</h1>
            <ConnectionStatusPill />
            <button
              onClick={refresh}
              disabled={refreshing}
              aria-label="Refresh the list"
              title="Refresh the list"
              className="press-scale flex h-9 w-9 items-center justify-center rounded-full bg-white text-ink-500 ring-1 ring-ink-200 hover:bg-ink-50 disabled:opacity-50"
            >
              <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
            </button>
          </div>
          <p className="text-sm text-ink-500">Who's arrived — search a name or scan the QR at the door.</p>
        </div>
        <div className="flex flex-wrap items-stretch gap-2">
          {event?.slug && <EventCheckinQr eventName={event.name} checkinUrl={`${window.location.origin}/e/${event.slug}/checkin`} />}
          <button
            onClick={() => setListOpen(true)}
            disabled={!loaded || totals.total === 0}
            title={loaded && totals.total === 0 ? 'No approved players yet' : 'Download the player list'}
            className="press-scale flex min-h-[62px] items-center gap-2 rounded-2xl border border-ink-200 bg-white px-4 text-sm font-bold text-ink-700 transition hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={16} className="text-brand-600" /> Player list
          </button>
        </div>
      </div>

      {listOpen && (
        <Suspense fallback={null}>
          <DownloadRegistrationsModal
            playerList
            event={event}
            categories={categories}
            registrations={registrations.filter((r) => r.status === 'approved')}
            onClose={() => setListOpen(false)}
          />
        </Suspense>
      )}

      {!loaded ? (
        <LoadingBlock />
      ) : (
        <>
          <div className="relative mb-4">
            <Search size={20} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-ink-300" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a player by name…"
              autoFocus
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

          <div className="mb-5 flex flex-col gap-4 rounded-2xl border border-ink-100 bg-white p-5 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <UserCheck size={20} strokeWidth={2.3} />
              </span>
              <div>
                <div className="font-display text-lg font-bold leading-none text-ink-900">
                  {totals.checkedIn} <span className="text-ink-400">/ {totals.total} checked in</span>
                </div>
                <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-ink-100">
                  <div
                    className="h-full rounded-full bg-brand-600 transition-all"
                    style={{ width: `${totals.total ? (totals.checkedIn / totals.total) * 100 : 0}%` }}
                  />
                </div>
              </div>
            </div>
            {askShirts && (
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                  <Shirt size={20} strokeWidth={2.3} />
                </span>
                <div>
                  <div className="font-display text-lg font-bold leading-none text-ink-900">
                    {shirtTotals.claimed} <span className="text-ink-400">/ {shirtTotals.total} shirts claimed</span>
                  </div>
                  <div className="mt-1 h-1.5 w-40 overflow-hidden rounded-full bg-ink-100">
                    <div
                      className="h-full rounded-full bg-emerald-600"
                      style={{ width: `${shirtTotals.total ? (shirtTotals.claimed / shirtTotals.total) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              </div>
            )}
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-2xl bg-ink-50 p-1 sm:rounded-full">
              {(askShirts ? [...FILTERS, SHIRT_FILTER] : FILTERS).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={`rounded-full px-3 py-1.5 text-xs font-bold transition ${
                    filter === f.id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-5">
            {sections.map(({ category, total, checkedIn, visible }) => (
              <div key={category.id} className="overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-sm">
                <div className="flex items-center justify-between border-b border-ink-100 bg-ink-50/70 px-5 py-3">
                  <span className="font-display text-sm font-bold text-ink-800">{category.name}</span>
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                      checkedIn === total ? 'bg-brand-100 text-brand-700' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {checkedIn} / {total} checked in
                  </span>
                </div>
                {visible.length === 0 ? (
                  <div className="px-5 py-6 text-center text-sm text-ink-400">No matching players.</div>
                ) : (
                  <div className="divide-y divide-ink-50">
                    {visible.map((p) => (
                      <div key={p.key} className={askShirts && !p.team ? 'flex items-center pr-3 sm:pr-5' : ''}>
                      <button
                        onClick={() => toggleCheckin(p)}
                        title={p.checkedIn ? 'Checked in — click to undo' : 'Check in manually'}
                        className="flex w-full min-w-0 items-center gap-3 px-5 py-3 text-left transition hover:bg-ink-50/60"
                      >
                        {p.checkedIn ? (
                          <CheckCircle2 size={18} className="shrink-0 text-brand-500" />
                        ) : (
                          <Circle size={18} className="shrink-0 text-ink-200" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold text-ink-800">
                            {p.name}
                            {p.partnerName && <span className="font-normal text-ink-400"> &nbsp;with {p.partnerName}</span>}
                          </div>
                          {p.members?.length > 0 && !askShirts && <div className="truncate text-xs text-ink-500">{p.members.join(' · ')}</div>}
                          {p.club && <div className="truncate text-xs text-ink-400">{p.club}</div>}
                        </div>
                        {p.checkedIn && p.checkedInAt && (
                          <div className="shrink-0 text-[11px] font-semibold text-brand-600">
                            {new Date(p.checkedInAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                          </div>
                        )}
                      </button>
                      {askShirts && p.shirts.length > 0 && (
                        <div className={p.team ? 'flex flex-wrap gap-1.5 px-5 pb-3 pl-[50px]' : 'shrink-0'}>
                          {p.shirts.map((s) => (
                            <ShirtButton key={s.key} shirt={s} showName={p.team} onClick={() => toggleShirt(p, s)} />
                          ))}
                        </div>
                      )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {sections.length === 0 && (
              <div className="rounded-2xl border border-dashed border-ink-200 bg-white py-16 text-center text-sm text-ink-400">
                <Users size={22} className="mx-auto mb-2 text-ink-300" />
                No approved players yet.
              </div>
            )}
          </div>
        </>
      )}
    </EventWorkspaceLayout>
  );
}

import { useState } from 'react';
import UmpireRequestAlerts from './UmpireRequestAlerts';
import { UmpireDeskContext } from '../../hooks/useUmpireDesk';
import { useUmpireRequests } from '../../hooks/useUmpireRequests';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeftRight, Award, CalendarClock, Check, Copy, ExternalLink, Gavel, LayoutGrid, ListOrdered, Lock, LogOut, Menu, MonitorPlay, PencilLine, QrCode, Settings, Shuffle, UserCog, Users, Wallet, WifiOff, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useEventAccess } from '../../context/EventAccessContext';
import { useOfflineSync } from '../../context/OfflineSyncContext';
import { permissionForNavId } from '../../data/permissions';
import Logo from '../ui/Logo';
import AppVersionBadge from './AppVersionBadge';

// Grouped by when an organizer needs them — setting up, on the day, the
// rest — so a first-timer sees the path instead of one long flat list.
const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid, group: 'setup' },
  { id: 'manage', label: 'Registrations', icon: UserCog, group: 'setup' },
  { id: 'brackets', label: 'Brackets', icon: Shuffle, group: 'setup' },
  { id: 'matchlist', label: 'Match List', icon: ListOrdered, group: 'setup' },
  { id: 'checkin', label: 'Check-in', icon: QrCode, group: 'day' },
  // Read-only projection of the match list; shares the Match List permission.
  { id: 'schedule', label: 'Match Schedule', icon: CalendarClock, permission: 'matchlist', group: 'day' },
  { id: 'preview', label: 'Preview Screen', icon: MonitorPlay, group: 'day' },
  { id: 'umpires', label: 'Umpires', icon: Gavel, group: 'day' },
  // Event-day category transfers and the extra score sheets they need.
  { id: 'transfers', label: 'Transfers', icon: ArrowLeftRight, permission: 'brackets', group: 'day' },
  { id: 'sponsors', label: 'Sponsors', icon: Award, group: 'more' },
  { id: 'accounting', label: 'Accounting', icon: Wallet, group: 'more' },
  { id: 'team', label: 'Team', icon: Users, ownerOnly: true, group: 'more' },
  { id: 'settings', label: 'Settings', icon: Settings, group: 'more' },
];

const NAV_GROUPS = [
  { id: 'setup', label: 'Set up' },
  { id: 'day', label: 'Tournament day' },
  { id: 'more', label: 'More' },
];

function NavButton({ item, active, onClick }) {
  const Icon = item.icon;
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${
        active ? 'bg-brand-600 text-white shadow-sm shadow-brand-600/30' : 'text-ink-300 hover:bg-white/5 hover:text-white'
      }`}
    >
      <Icon size={17} strokeWidth={2.3} />
      {item.label}
    </button>
  );
}

export default function EventWorkspaceLayout({ event: eventProp, children }) {
  const { eventId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, signOut } = useAuth();
  const { pushToast } = useToast();
  const { event: ctxEvent, isOwner, can, firstAllowedNavId } = useEventAccess();
  const { forcedOffline, setForcedOffline } = useOfflineSync();
  // Accepts an explicit `event` prop (pages mid-conversion still pass their
  // own local state) but falls back to the shared one every page under
  // EventAccessLayout already has, so pages can drop the prop entirely once
  // converted without this layout needing a matching change each time.
  const event = eventProp ?? ctxEvent;
  const eventName = event?.name;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // The page players see. A draft isn't public yet, so it's only offered
  // once the event is published.
  const publicPath = event?.slug && event?.is_published ? `/e/${event.slug}` : null;
  const copyPublicLink = () => {
    const url = `${window.location.origin}${publicPath}`;
    navigator.clipboard?.writeText(url).then(
      () => {
        setCopied(true);
        pushToast('Event link copied', 'success');
        setTimeout(() => setCopied(false), 2000);
      },
      () => pushToast(url, 'info')
    );
  };
  // Umpire phones' help calls, medical timeouts and next-umpire line-ups,
  // polled once here for every event page (see useUmpireDesk).
  const umpireDesk = useUmpireRequests(eventId, { enabled: isOwner || can('matchlist') || can('umpires') });

  const visibleItems = NAV_ITEMS.filter((item) => (item.ownerOnly ? isOwner : can(item.permission ?? permissionForNavId(item.id))));
  const activeId = NAV_ITEMS.find((item) => location.pathname.endsWith(`/${item.id}`))?.id || firstAllowedNavId || 'manage';

  const goTo = (id) => {
    navigate(`/events/${eventId}/${id}`);
    setMobileOpen(false);
  };

  const handleSignOut = async () => {
    await signOut();
    pushToast('Signed out', 'success');
    navigate('/login');
  };

  const sidebarContent = (
    <div className="flex h-full w-64 shrink-0 flex-col overflow-y-auto overscroll-contain bg-ink-950 px-4 py-5">
      <div className="mb-6 flex items-center justify-between px-1">
        <Link to="/dashboard" className="flex items-center gap-2.5">
          <Logo size={34} />
          <div className="leading-tight">
            <div className="font-display text-base font-bold text-white">DinkManager</div>
            <div className="text-[10px] font-medium text-ink-400">Tournament Manager</div>
          </div>
        </Link>
        <button onClick={() => setMobileOpen(false)} className="rounded-lg p-1 text-ink-400 hover:bg-white/5 lg:hidden">
          <X size={18} />
        </button>
      </div>

      <div className="mb-5 rounded-xl bg-white/5 p-2.5">
        <div className="truncate px-0.5 text-xs font-semibold text-white">{eventName || 'Loading…'}</div>
        {/* The way into the event's details (name, dates, venue, categories,
            description…) — a full-size button so it's never missed. */}
        {can('edit_event') && (
          <Link
            to={`/events/${eventId}/edit`}
            onClick={() => setMobileOpen(false)}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-white px-3 py-2.5 text-sm font-bold text-ink-900 shadow-sm transition hover:bg-brand-50 active:scale-[0.98]"
          >
            <PencilLine size={16} strokeWidth={2.3} className="text-brand-600" /> Edit Event Details
          </Link>
        )}
        {publicPath ? (
          <div className="mt-2 flex gap-1.5">
            <a
              href={publicPath}
              target="_blank"
              rel="noopener"
              onClick={() => setMobileOpen(false)}
              className="flex min-h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-white/10 px-3 text-sm font-semibold text-white transition hover:bg-white/15 active:scale-[0.98]"
            >
              <ExternalLink size={15} strokeWidth={2.3} /> View Page
            </a>
            <button
              type="button"
              onClick={copyPublicLink}
              title="Copy the event link"
              aria-label="Copy the event link"
              className="flex min-h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white transition hover:bg-white/15 active:scale-[0.95]"
            >
              {copied ? <Check size={15} strokeWidth={2.5} className="text-accent-teal" /> : <Copy size={15} strokeWidth={2.3} />}
            </button>
          </div>
        ) : (
          event && !event.is_published && (
            <p className="mt-2 px-0.5 text-[11px] leading-snug text-ink-400">Your event page goes live when you publish the event.</p>
          )
        )}
      </div>

      <nav className="flex flex-col gap-4">
        {NAV_GROUPS.map((g) => {
          const items = visibleItems.filter((item) => item.group === g.id);
          if (items.length === 0) return null;
          return (
            <div key={g.id} className="flex flex-col gap-1">
              <div className="mb-1 px-3 text-[10px] font-bold uppercase tracking-wide text-ink-500">{g.label}</div>
              {items.map((item) => (
                <NavButton key={item.id} item={item} active={activeId === item.id} onClick={() => goTo(item.id)} />
              ))}
            </div>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-2 pt-4">
        <AppVersionBadge />
        <div className="truncate px-1 text-[10px] text-ink-500">{user?.email}</div>
        <button
          onClick={handleSignOut}
          className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-ink-400 transition hover:bg-white/5 hover:text-white"
        >
          <LogOut size={14} /> Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#f3f6f8]">
      <div className="hidden lg:block">{sidebarContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-[8000] flex lg:hidden">
          <div className="absolute inset-0 bg-ink-950/60 backdrop-blur-sm animate-fade-in" onClick={() => setMobileOpen(false)} />
          <div className="relative animate-modal-in">{sidebarContent}</div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-ink-100 bg-white/85 px-4 py-3 backdrop-blur-md lg:hidden">
          <button onClick={() => setMobileOpen(true)} className="flex h-9 w-9 items-center justify-center rounded-xl border border-ink-200 text-ink-600">
            <Menu size={18} />
          </button>
          <span className="min-w-0 flex-1 truncate font-display text-sm font-bold text-ink-900">{eventName}</span>
          {publicPath && (
            <a
              href={publicPath}
              target="_blank"
              rel="noopener"
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-ink-200 px-3 text-xs font-bold text-ink-700"
            >
              <ExternalLink size={14} /> View page
            </a>
          )}
        </header>
        {event?.status === 'finished' && (
          <div className="sticky top-0 z-30 flex items-center gap-2 bg-ink-900 px-4 py-2 text-xs font-semibold text-white sm:px-6">
            <Lock size={13} className="shrink-0" /> This event is finished and locked — data is preserved but no longer editable. View, export, or duplicate it instead.
          </div>
        )}
        {forcedOffline && (
          <div className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 bg-amber-600 px-4 py-2 text-xs font-semibold text-white sm:px-6">
            <span className="flex items-center gap-2">
              <WifiOff size={13} className="shrink-0" /> Offline mode is on — live-match changes are saved on this device and sync when you turn it off.
            </span>
            <button
              onClick={() => setForcedOffline(false)}
              className="shrink-0 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold transition hover:bg-white/25"
            >
              Go back online
            </button>
          </div>
        )}
        <UmpireDeskContext.Provider value={umpireDesk}>
          <main key={location.pathname} className="animate-page-in mx-auto w-full max-w-[1200px] flex-1 px-4 py-6 sm:px-6">
            {children}
          </main>
          {/* Help calls, medical timeouts and next-umpire line-ups, on every event page. */}
          <UmpireRequestAlerts />
        </UmpireDeskContext.Provider>
      </div>
    </div>
  );
}

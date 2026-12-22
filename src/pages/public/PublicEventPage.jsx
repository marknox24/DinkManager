import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Award,
  CalendarDays,
  CloudSun,
  Coins,
  ExternalLink,
  Globe,
  Home,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Mail,
  MapPin,
  Medal,
  Phone,
  QrCode,
  ShieldCheck,
  Share2,
  Ticket,
  Sun,
  Trophy,
  User,
  Users,
} from 'lucide-react';
import Logo from '../../components/ui/Logo';
import Tabs from '../../components/ui/Tabs';
import Modal from '../../components/ui/Modal';
import FaqAccordion from '../../components/ui/FaqAccordion';
import WhosPlayingSection, { PlayersStrip } from '../../components/public/WhosPlayingSection';
import { usePublicRoster } from '../../hooks/usePublicRoster';
import MatchScheduleView from '../../components/schedule/MatchScheduleView';
import BracketView from '../../components/brackets/BracketView';
import PartnerRevealView from '../../components/brackets/PartnerRevealView';
import { bracketTreeApplies } from '../../utils/bracketTree';
import QualificationPanel from '../../components/public/QualificationPanel';
import { savedRegistrations, statusPath } from '../../utils/refunds';
// Lazy: pulls in qrcode + html-to-image, deferred until a visitor actually
// opens the QR modal (same reasoning as the organizer editor's Share QR).
const ShareEventQrModal = lazy(() => import('../../components/organizer/ShareEventQrModal'));
import {
  getEventMediaUrl,
  getCoverPhotoObjectPosition,
  loadPublicEventBundle,
} from '../../data/eventsApi';
import { getMyRegistrationsForEvent } from '../../data/playerApi';
import { COURT_TYPES } from '../../data/constants';
import { formatDateRange } from '../../utils/format';
import { waitlistReason } from '../../utils/waitlist';
import { usableCourts } from '../../utils/courts';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import useSeo, { SITE_URL } from '../../hooks/useSeo';
import StatusBadge from '../../components/organizer/StatusBadge';
import RegistrationStatusBadge from '../../components/player/RegistrationStatusBadge';
import { copyToClipboard } from '../../utils/clipboard';
import { renderRichText, stripRichText } from '../../utils/richText';

const CONTACT_ICONS = { Phone, Email: Mail, Website: Globe };
const COURT_TYPE_ICONS = { indoor: Home, outdoor: Sun, mixed: CloudSun };

// wide: the facts players need in full (when, where, registration window)
// take the whole row on phones instead of being cut off at half width.
function FactTile({ icon: Icon, sub, label, wide }) {
  return (
    <div className={`flex items-center gap-2.5 rounded-xl bg-ink-50 px-3.5 py-3 ${wide ? 'col-span-2 sm:col-span-1' : ''}`}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-brand-600">
        <Icon size={15} />
      </span>
      <div className="min-w-0">
        <div className="text-[10px] font-bold uppercase tracking-wide text-ink-400">{sub}</div>
        <div className="break-words text-sm font-semibold leading-snug text-ink-800">{label}</div>
      </div>
    </div>
  );
}

function spotsLeftLabel(max, taken) {
  const left = Math.max(0, max - taken);
  return left === 0 ? 'Full' : `${left} spot${left === 1 ? '' : 's'} left`;
}

function availabilityLabel(closed, waitlist) {
  if (closed) return 'Closed';
  if (waitlist === 'closed') return 'Registration closed';
  if (waitlist === 'full') return 'Waiting list';
  return 'Open';
}

function availabilityTone(closed, waitlist) {
  if (closed) return 'bg-ink-100 text-ink-500';
  if (waitlist) return 'bg-amber-100 text-amber-800';
  return 'bg-brand-50 text-brand-700';
}

function CategoryCard({ cat, count, closed, myReg, onViewDetails, linkBase }) {
  const [expanded, setExpanded] = useState(false);
  const activeCount = count?.active_count || 0;
  const waitlist = waitlistReason(cat, activeCount);
  const longDescription = (cat.description || '').length > 160;
  const hasQualification = (cat.qualification || []).length > 0 || cat.qualification_notes || cat.disqualification_notes;
  // Closed or full: the card recedes (faded, flat, dashed edge, no lift) so open
  // divisions stand out — but the status badge and the button stay crisp,
  // because joining the waiting list is still a real action.
  const unavailable = Boolean(closed || waitlist);
  const muted = unavailable ? 'opacity-55 grayscale' : '';
  const fillPct = cat.max_slots ? Math.min(100, Math.round((activeCount / cat.max_slots) * 100)) : 0;
  const hasExtra = Boolean(cat.image_path || longDescription || cat.prize_second_runner_up);

  return (
    <div
      className={`flex flex-col rounded-2xl border p-5 ${
        unavailable ? 'border-dashed border-ink-200 bg-ink-50/60' : 'hover-lift border-ink-100 bg-white shadow-sm'
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`font-semibold text-ink-900 ${muted}`}>{cat.name}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${availabilityTone(closed, waitlist)}`}>{availabilityLabel(closed, waitlist)}</span>
        {myReg && <RegistrationStatusBadge status={myReg.status} />}
      </div>
      <div className={`mt-1 text-xs text-ink-500 ${muted}`}>
        {cat.random_partner ? `${cat.match_type} (random partner, sign up alone)` : cat.match_type} &middot; {cat.format} &middot;{' '}
        {cat.fee_amount > 0 ? `${cat.fee_amount} ${cat.fee_currency}` : 'Free'}
        {cat.max_slots ? ` · ${spotsLeftLabel(cat.max_slots, activeCount)}` : ''}
      </div>
      {cat.max_slots != null && cat.max_slots > 0 && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-ink-100" aria-hidden="true">
          <div className={`h-full rounded-full ${waitlist ? 'bg-amber-400' : 'bg-brand-500'}`} style={{ width: `${waitlist === 'full' ? 100 : fillPct}%` }} />
        </div>
      )}
      <div className={muted}>
        {cat.description && (
          <div className="mt-2">
            <p className={`whitespace-pre-line text-xs text-ink-600 ${expanded ? '' : 'line-clamp-3'}`}>{renderRichText(cat.description)}</p>
            {longDescription && (
              <button onClick={() => setExpanded((e) => !e)} className="mt-1 text-[11px] font-bold text-brand-600 hover:text-brand-700">
                {expanded ? 'Show less' : 'Read more'}
              </button>
            )}
          </div>
        )}
        {(cat.prize_champion || cat.prize_runner_up) && (
          <div className="mt-1 flex items-center gap-1 text-xs text-amber-700">
            <Trophy size={12} /> {cat.prize_champion}
            {cat.prize_runner_up ? ` · ${cat.prize_runner_up}` : ''}
          </div>
        )}
        {hasQualification && (
          <div className="mt-1 flex items-center gap-1 text-xs text-brand-600">
            <ShieldCheck size={12} /> Rules on who can join
          </div>
        )}
      </div>
      {/* Open category with no requirements: go straight to the form (the
          popup would only repeat this card). Requirements: show them first.
          Extra details (photo, long text, prizes): an optional link. */}
      {!unavailable && !hasQualification ? (
        <div className="mt-3 flex flex-col gap-1.5">
          <Link
            to={`${linkBase}/register?category=${cat.id}`}
            className="press-scale flex min-h-11 items-center justify-center rounded-full bg-brand-600 px-4 py-2 text-center text-sm font-bold text-white shadow-sm transition-colors hover:bg-brand-700"
          >
            Register
          </Link>
          {hasExtra && (
            <button
              type="button"
              onClick={() => onViewDetails(cat)}
              className="self-center rounded-full px-3 py-1.5 text-xs font-bold text-brand-600 transition-colors hover:bg-brand-50"
            >
              More details
            </button>
          )}
        </div>
      ) : (
        <button
          onClick={() => onViewDetails(cat)}
          className={`press-scale mt-3 flex min-h-11 items-center justify-center gap-1.5 rounded-full px-4 py-2 text-center text-sm font-bold transition-colors ${
            closed
              ? 'bg-ink-100 text-ink-600 hover:bg-ink-200'
              : waitlist
                ? 'bg-white text-amber-800 ring-1 ring-amber-300 hover:bg-amber-50'
                : 'bg-brand-600 text-white shadow-sm hover:bg-brand-700'
          }`}
        >
          {hasQualification && !unavailable && <ShieldCheck size={14} />}
          {closed ? 'View category details' : waitlist ? 'Join waiting list' : 'See who can join & register'}
        </button>
      )}
    </div>
  );
}

function CategoryDetailModal({ cat, count, linkBase, closed, myReg, onClose }) {
  const activeCount = count?.active_count || 0;
  const waitlist = waitlistReason(cat, activeCount);
  const qualification = cat.qualification || [];

  return (
    <Modal open onClose={onClose} title={cat.name} icon={Trophy} maxWidth="max-w-xl">
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${availabilityTone(closed, waitlist)}`}>{availabilityLabel(closed, waitlist)}</span>
          {myReg && <RegistrationStatusBadge status={myReg.status} />}
          <span className="text-xs text-ink-500">
            {cat.random_partner ? `${cat.match_type} (random partner, sign up alone)` : cat.match_type} &middot; {cat.format} &middot;{' '}
        {cat.fee_amount > 0 ? `${cat.fee_amount} ${cat.fee_currency}` : 'Free'}
            {cat.max_slots ? ` · ${spotsLeftLabel(cat.max_slots, activeCount)}` : ''}
          </span>
        </div>

        {(cat.prize_champion || cat.prize_runner_up || cat.prize_second_runner_up) && (
          <div className="overflow-hidden rounded-2xl border border-amber-200 bg-gradient-to-b from-amber-50 to-white">
            <div className="flex items-center gap-1.5 border-b border-amber-100 bg-amber-50/70 px-4 py-2.5">
              <Trophy size={13} className="text-amber-600" />
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-amber-800">Prizes up for grabs</h4>
            </div>
            <div className="flex flex-col divide-y divide-amber-100/70 px-4">
              {cat.prize_champion && (
                <div className="flex items-center gap-3 py-2.5">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950 shadow-sm ring-2 ring-amber-200">
                    <Medal size={18} strokeWidth={2.3} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-amber-700">Champion</div>
                    <div className="truncate text-lg font-extrabold text-ink-900">{cat.prize_champion}</div>
                  </div>
                </div>
              )}
              {cat.prize_runner_up && (
                <div className="flex items-center gap-3 py-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-slate-200 to-slate-400 text-slate-700">
                    <Medal size={16} strokeWidth={2.3} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-ink-400">Runner-up</div>
                    <div className="truncate text-base font-bold text-ink-800">{cat.prize_runner_up}</div>
                  </div>
                </div>
              )}
              {cat.prize_second_runner_up && (
                <div className="flex items-center gap-3 py-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-orange-300 to-orange-500 text-orange-950">
                    <Medal size={16} strokeWidth={2.3} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-ink-400">2nd Runner-up</div>
                    <div className="truncate text-base font-bold text-ink-800">{cat.prize_second_runner_up}</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {(cat.image_path || cat.description) && (
          <div className="rounded-2xl border border-ink-100 bg-ink-50/40 p-4">
            <h4 className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">About this category</h4>
            {cat.image_path && (
              <img
                src={getEventMediaUrl(cat.image_path)}
                alt=""
                className="mb-3 max-h-[70vh] w-full rounded-xl border border-ink-100 object-contain"
              />
            )}
            {cat.description && <p className="whitespace-pre-line text-sm leading-relaxed text-ink-600">{renderRichText(cat.description)}</p>}
          </div>
        )}

        <QualificationPanel qualification={qualification} qualificationNotes={cat.qualification_notes} disqualificationNotes={cat.disqualification_notes} />

        {myReg && (
          <p className="text-xs text-ink-500">
            You already have a <span className="font-semibold text-ink-700">{myReg.status}</span> registration in this category.
          </p>
        )}

        {!closed && waitlist && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <span className="font-semibold">
              {waitlist === 'closed' ? 'Registration for this category is closed.' : 'This category is full.'}
            </span>{' '}
            You can still join the waiting list — no payment needed now. The organizer will contact you if a spot opens.
          </div>
        )}

        {closed ? (
          <div className="rounded-2xl bg-ink-50 px-5 py-3 text-center text-sm font-semibold text-ink-500">
            This event has ended — registration is closed.
          </div>
        ) : (
          <Link
            to={`${linkBase}/register?category=${cat.id}`}
            className="block rounded-full bg-brand-600 px-5 py-3 text-center text-sm font-bold text-white shadow-sm transition hover:bg-brand-700"
          >
            {waitlist ? 'Join waiting list' : 'Register for this category'}
          </Link>
        )}
      </div>
    </Modal>
  );
}

// "SideOut Premier Pickleball Cebu - Alang Alang, Mandaue City" -> "Mandaue City"
function cityOf(address) {
  const parts = (address || '').split(',').map((p) => p.trim()).filter(Boolean);
  return parts[parts.length - 1] || '';
}

function truncate(text, max) {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

const EVENT_STATUS_SCHEMA = {
  cancelled: 'https://schema.org/EventCancelled',
  rescheduled: 'https://schema.org/EventRescheduled',
};

// schema.org SportsEvent — makes the page eligible for Google's event
// listings. Google requires name, startDate and a location with an address.
function eventJsonLd(event, categories, path) {
  if (!event.start_date || !event.location_address) return null;
  const url = `${SITE_URL}${path}`;
  const paid = categories.filter((c) => c.fee_amount != null && c.fee_currency);
  const currencies = new Set(paid.map((c) => c.fee_currency));
  const amounts = paid.map((c) => Number(c.fee_amount));
  return {
    '@context': 'https://schema.org',
    '@type': 'SportsEvent',
    name: event.name,
    sport: 'Pickleball',
    description: truncate(stripRichText(event.description), 500) || undefined,
    url,
    image: event.cover_photo_path ? [getEventMediaUrl(event.cover_photo_path)] : undefined,
    startDate: event.start_date,
    endDate: event.end_date || event.start_date,
    eventStatus: EVENT_STATUS_SCHEMA[event.status] || 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: { '@type': 'Place', name: event.location_address, address: event.location_address },
    organizer: { '@type': 'Organization', name: event.organizer_name || 'DinkManager tournament organizer', url },
    offers:
      paid.length > 0 && currencies.size === 1
        ? {
            '@type': 'AggregateOffer',
            lowPrice: Math.min(...amounts),
            highPrice: Math.max(...amounts),
            priceCurrency: paid[0].fee_currency,
            url: `${url}#divisions`,
            availability: event.status === 'finished' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
          }
        : undefined,
  };
}

function eventSeo(event, categories, { token, slug }) {
  // Private share links must never be indexed; neither should a missing event.
  if (token || event === null) return { title: 'Tournament | DinkManager', noindex: true };
  if (!event) return { path: `/e/${slug}` };
  const path = `/e/${event.slug}`;
  const city = cityOf(event.location_address);
  const when = formatDateRange(event.start_date, event.end_date, '');
  const lead = ['Pickleball tournament', when && `on ${when}`, event.location_address && `at ${event.location_address}`].filter(Boolean).join(' ');
  const divisions = categories.length > 0 ? ` ${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}.` : '';
  return {
    title: `${event.name} — Pickleball Tournament${city ? ` in ${city}` : ''} | DinkManager`,
    description: truncate(`${lead}.${divisions} ${stripRichText(event.description) || 'View categories, fees and prizes, and register online.'}`, 160),
    path,
    image: event.cover_photo_path ? getEventMediaUrl(event.cover_photo_path) : undefined,
    jsonLd: eventJsonLd(event, categories, path),
  };
}

export default function PublicEventPage() {
  const { slug, token } = useParams();
  const { pushToast } = useToast();
  const { user } = useAuth();
  const [event, setEvent] = useState(undefined);
  const [categories, setCategories] = useState([]);
  const [counts, setCounts] = useState([]);
  const [sponsors, setSponsors] = useState([]);
  const [descExpanded, setDescExpanded] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState(null);
  const [myRegsByCategory, setMyRegsByCategory] = useState({});
  const [qrModalOpen, setQrModalOpen] = useState(false);
  // The organizer's "Show registered players" switch. Off, the roster is never
  // requested (the database would return nothing anyway) and both the hero
  // strip and Who's playing are left out. Missing means on.
  const showRoster = event?.show_public_roster !== false;
  const roster = usePublicRoster(showRoster ? event?.id : undefined);
  const [rosterExpanded, setRosterExpanded] = useState(() => window.location.hash === '#players');

  const linkBase = token ? `/t/${token}` : `/e/${slug}`;
  // The phone's floating "Register now" bar slides away while the category
  // list is on screen — tapping it there would do nothing.
  const [categoriesEl, setCategoriesEl] = useState(null);
  const [categoriesInView, setCategoriesInView] = useState(false);
  useEffect(() => {
    if (!categoriesEl || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([entry]) => setCategoriesInView(entry.isIntersecting), { rootMargin: '0px 0px -30% 0px' });
    io.observe(categoriesEl);
    return () => io.disconnect();
  }, [categoriesEl]);

  // Registrations made on this device (guests included), so a player can
  // always get back to their status even when the player list is hidden.
  const savedForEventId = event?.id;
  const mySavedRegs = useMemo(() => (savedForEventId ? savedRegistrations(savedForEventId) : []), [savedForEventId]);

  useEffect(() => {
    loadPublicEventBundle(token ? { token } : { slug }, ['counts', 'sponsors'])
      .then(({ event: ev, categories: cats, counts: cnts, sponsors: sps }) => {
        setEvent(ev);
        setCategories(cats);
        setCounts(cnts);
        setSponsors(sps);
      })
      .catch(() => setEvent(null));
  }, [slug, token]);

  // A shared /e/slug#players link: the section doesn't exist yet when the
  // browser would normally jump to it.
  const eventLoaded = !!event;
  useEffect(() => {
    if (eventLoaded && window.location.hash === '#players') document.getElementById('players')?.scrollIntoView();
  }, [eventLoaded]);

  // Only when a player is signed in, and only for this one event — shows
  // "you're already registered" per division without touching the public,
  // anonymous-reachable load above.
  useEffect(() => {
    if (!user || !event?.id) return;
    getMyRegistrationsForEvent(user.id, event.id)
      .then((regs) => {
        const map = {};
        // A player registering twice in the same category (allowed today,
        // nothing blocks it) shows their most relevant one — prefer a
        // non-denied entry over a denied one.
        regs.forEach((r) => {
          if (!map[r.category_id] || ['denied', 'refunded'].includes(map[r.category_id].status)) map[r.category_id] = r;
        });
        setMyRegsByCategory(map);
      })
      .catch(() => {});
  }, [user, event?.id]);

  useSeo(eventSeo(event, categories, { token, slug }));

  if (event === undefined) {
    return <div className="flex min-h-screen items-center justify-center bg-[#f3f6f8] text-sm text-ink-400">Loading…</div>;
  }

  if (event === null) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-2 bg-[#f3f6f8] px-4 text-center">
        <h1 className="font-display text-xl font-bold text-ink-900">Event not found</h1>
        <p className="text-sm text-ink-500">This tournament may not be published yet, or the link is incorrect.</p>
      </div>
    );
  }

  const handleShare = async () => {
    const ok = await copyToClipboard(window.location.href);
    pushToast(ok ? 'Link copied' : 'Could not copy link', ok ? 'success' : 'error');
  };

  const policyContent = [
    event.cancellation_policy && { label: 'Cancellation / rain policy', text: event.cancellation_policy },
    event.refund_policy && { label: 'Refund policy', text: event.refund_policy },
  ].filter(Boolean);

  const sections = [
    { id: 'overview', label: 'Overview', content: event.description },
    { id: 'rules', label: 'Rules', content: event.rules },
    { id: 'venue', label: 'Venue', content: event.venue_guidelines },
    { id: 'schedule', label: 'Schedule', content: event.schedule },
    { id: 'prizes', label: 'Prizes', content: event.prize_pool },
    { id: 'policies', label: 'Policies', content: policyContent.length > 0 ? policyContent : null },
    { id: 'announcements', label: 'Announcements', content: event.announcements },
    { id: 'faq', label: 'FAQ', content: event.faq },
    // Random partner categories: the live partner draw and "Find my partner".
    { id: 'partners', label: 'Partners', content: categories.some((c) => c.random_partner) },
    { id: 'matches', label: 'Match Schedule', content: categories.length > 0 },
    { id: 'bracket', label: 'Bracket View', content: categories.some(bracketTreeApplies) },
  ].filter((s) => s.content);

  const matchTypes = [...new Set(categories.map((c) => c.match_type).filter(Boolean))];
  const formats = [...new Set(categories.map((c) => c.format).filter(Boolean))];

  const feeCategories = categories.filter((c) => c.fee_amount != null);
  let feeLabel = null;
  if (feeCategories.length > 0) {
    const currencies = new Set(feeCategories.map((c) => c.fee_currency));
    const amounts = feeCategories.map((c) => c.fee_amount);
    if (amounts.every((a) => a === 0)) {
      feeLabel = 'Free';
    } else if (currencies.size > 1) {
      feeLabel = 'Fees vary by category';
    } else {
      const min = Math.min(...amounts);
      const max = Math.max(...amounts);
      feeLabel = min === max ? `${min} ${feeCategories[0].fee_currency}` : `${min}–${max} ${feeCategories[0].fee_currency}`;
    }
  }

  const activeCountFor = (c) => counts.find((x) => x.category_id === c.id)?.active_count || 0;
  const allWaitlisted = categories.length > 0 && categories.every((c) => waitlistReason(c, activeCountFor(c)));
  const cappedCategories = categories.filter((c) => c.max_slots != null && !c.registration_closed);
  const allCapped = categories.every((c) => c.max_slots != null || c.registration_closed);
  const totalCap = cappedCategories.reduce((sum, c) => sum + c.max_slots, 0);
  const totalFilled = cappedCategories.reduce((sum, c) => sum + Math.min(c.max_slots, activeCountFor(c)), 0);
  const slotsInfo =
    (cappedCategories.length > 0 && allCapped) || allWaitlisted
      ? {
          total: totalCap,
          filled: totalFilled,
          pct: allWaitlisted ? 100 : totalCap > 0 ? Math.min(100, Math.round((totalFilled / totalCap) * 100)) : 0,
          label: allWaitlisted || totalFilled >= totalCap ? 'Waitlist only' : `${totalCap - totalFilled} spot${totalCap - totalFilled === 1 ? '' : 's'} left`,
        }
      : null;

  // When every category is full (or closed), "Register now" would promise a
  // spot that isn't there; the cards below offer the waiting list instead.
  const registerLabel = event.status === 'finished' ? 'View categories' : allWaitlisted ? 'Join waiting list' : 'Register now';

  const prizeCount = categories.filter((c) => c.prize_champion).length;

  const facts = [
    { icon: CalendarDays, wide: true, sub: 'When', label: formatDateRange(event.start_date, event.end_date, 'Dates to be announced') },
    (event.registration_open_date || event.registration_close_date) && {
      icon: CalendarDays,
      wide: true,
      sub: 'Registration window',
      label: formatDateRange(event.registration_open_date, event.registration_close_date),
    },
    event.location_address && { icon: MapPin, wide: true, sub: 'Where', label: event.location_address },
    event.num_courts != null && { icon: LayoutGrid, sub: 'Courts', label: `${usableCourts(event)} court${usableCourts(event) === 1 ? '' : 's'}` },
    event.court_type && { icon: COURT_TYPE_ICONS[event.court_type] || LayoutGrid, sub: 'Court type', label: COURT_TYPES.find((c) => c.value === event.court_type)?.label },
    categories.length > 0 && { icon: Trophy, sub: 'Categories', label: `${categories.length} categor${categories.length === 1 ? 'y' : 'ies'}` },
    feeLabel && { icon: Coins, sub: 'Registration fee', label: feeLabel },
    matchTypes.length === 1 && { icon: Users, sub: 'Open to', label: matchTypes[0] },
    matchTypes.length > 1 && { icon: Users, sub: 'Open to', label: 'All levels — see categories' },
    formats.length === 1 && { icon: Layers, sub: 'Format', label: formats[0] },
  ].filter(Boolean);

  const hasOrganizerInfo = !!(event.organizer_name || (event.contacts || []).length > 0);
  const hasVenueInfo = !!(event.location_address || event.court_type);

  const longDescription = (event.description || '').length > 220;
  const selectedCategory = categories.find((c) => c.id === selectedCategoryId);

  return (
    <div className="min-h-screen bg-[#f3f6f8] pb-24 lg:pb-0">
      <header className="bg-gradient-to-br from-ink-900 to-ink-800 px-4 py-10 text-white sm:px-6">
        <div className="mx-auto max-w-6xl">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10">
                <Logo size={22} />
              </span>
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-300">DinkManager Tournament</span>
            </div>
            <div className="flex items-center gap-3">
              <Link to="/tournaments" className="text-xs font-semibold text-ink-300 hover:text-white">
                Browse tournaments
              </Link>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl font-bold sm:text-3xl">{event.name}</h1>
            <StatusBadge status={event.status} />
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
        <div className="overflow-hidden rounded-2xl border border-ink-100 bg-white shadow-sm">
          {event.cover_photo_path ? (
            <img
              src={getEventMediaUrl(event.cover_photo_path)}
              alt=""
              className="h-56 w-full object-cover sm:h-72"
              style={{ objectPosition: getCoverPhotoObjectPosition(event) }}
            />
          ) : (
            <div className="flex h-48 w-full items-center justify-center bg-gradient-to-br from-brand-50 to-brand-100 text-brand-300 sm:h-64">
              <ImageIcon size={32} />
            </div>
          )}
          <div className="p-5 sm:p-6">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
              <button
                onClick={handleShare}
                className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-700 transition hover:bg-ink-50"
              >
                <Share2 size={14} /> Share
              </button>
              <button
                onClick={() => setQrModalOpen(true)}
                title="Share via QR code"
                className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-700 transition hover:bg-ink-50"
              >
                <QrCode size={14} /> QR code
              </button>
              <a href="#divisions" className="rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700">
                {registerLabel}
              </a>
              {mySavedRegs.length > 0 && (
                <Link
                  to={statusPath(linkBase, mySavedRegs[0].id)}
                  className="flex items-center gap-1.5 rounded-full bg-brand-50 px-3.5 py-2 text-xs font-bold text-brand-700 ring-1 ring-brand-200 transition hover:bg-brand-100"
                >
                  <Ticket size={14} /> {mySavedRegs.length === 1 ? 'My registration status' : `My registrations (${mySavedRegs.length})`}
                </Link>
              )}
              {slotsInfo && (
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <span className={`text-xs font-bold ${slotsInfo.filled >= slotsInfo.total ? 'text-amber-700' : 'text-brand-700'}`}>
                    {slotsInfo.label}
                  </span>
                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-ink-100">
                    <div className="h-full rounded-full bg-brand-600" style={{ width: `${slotsInfo.pct}%` }} />
                  </div>
                  {slotsInfo.total > 0 && (
                    <span className="text-[11px] text-ink-400">
                      {slotsInfo.filled} of {slotsInfo.total} taken
                    </span>
                  )}
                </div>
              )}
            </div>

            {showRoster && (
              <PlayersStrip rows={roster.rows} hasRegistrations={counts.some((c) => c.active_count > 0)} onOpen={() => setRosterExpanded(true)} />
            )}

            {event.description && (
              <div className="mt-4">
                <p className={`whitespace-pre-line text-sm leading-relaxed text-ink-600 ${descExpanded ? '' : 'line-clamp-3'}`}>{renderRichText(event.description)}</p>
                {longDescription && (
                  <button onClick={() => setDescExpanded((e) => !e)} className="mt-1 text-xs font-bold text-brand-600 hover:text-brand-700">
                    {descExpanded ? 'Show less' : 'Read more'}
                  </button>
                )}
              </div>
            )}

            {facts.length > 0 && (
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {facts.map((f, i) => (
                  <FactTile key={i} icon={f.icon} sub={f.sub} label={f.label} wide={f.wide} />
                ))}
              </div>
            )}
          </div>
        </div>

        <section ref={setCategoriesEl} id="divisions" className="scroll-mt-6 rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <Trophy size={17} strokeWidth={2.3} />
              </span>
              <div>
                <h2 className="font-display text-base font-bold text-ink-900">Categories</h2>
                <p className="text-xs text-ink-500">{event.status === 'finished' ? 'This event has ended — registration is closed.' : 'Choose a category to register.'}</p>
              </div>
            </div>
            {prizeCount > 0 && (
              <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-700">
                <Trophy size={12} /> Prizes for {prizeCount} of {categories.length} categor{categories.length === 1 ? 'y' : 'ies'}
              </span>
            )}
          </div>
          {categories.length === 0 && <p className="text-sm text-ink-400">Categories will be posted soon.</p>}
          {categories.length > 0 && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {categories.map((cat) => (
                <CategoryCard
                  key={cat.id}
                  cat={cat}
                  count={counts.find((c) => c.category_id === cat.id)}
                  closed={event.status === 'finished'}
                  myReg={myRegsByCategory[cat.id]}
                  onViewDetails={(c) => setSelectedCategoryId(c.id)}
                  linkBase={linkBase}
                />
              ))}
            </div>
          )}
        </section>

        {showRoster && (
          <WhosPlayingSection
            categories={categories}
            counts={counts}
            roster={roster}
            closed={event.status === 'finished'}
            expanded={rosterExpanded}
            onExpandedChange={setRosterExpanded}
          />
        )}

        {sections.length > 0 && (
          <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
            <Tabs
              tabs={sections.map((s) => ({
                ...s,
                content:
                  s.id === 'policies' ? (
                    <div className="flex flex-col gap-4">
                      {s.content.map((p) => (
                        <div key={p.label}>
                          <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-ink-400">{p.label}</h4>
                          <p className="whitespace-pre-line text-sm leading-relaxed text-ink-600">{renderRichText(p.text)}</p>
                        </div>
                      ))}
                    </div>
                  ) : s.id === 'faq' ? (
                    <FaqAccordion raw={s.content} />
                  ) : s.id === 'partners' ? (
                    <PartnerRevealView event={event} categories={categories} />
                  ) : s.id === 'matches' ? (
                    <MatchScheduleView event={event} categories={categories} mode="public" />
                  ) : s.id === 'bracket' ? (
                    <BracketView event={event} categories={categories} />
                  ) : (
                    <p className="whitespace-pre-line text-sm leading-relaxed text-ink-600">{renderRichText(s.content)}</p>
                  ),
              }))}
            />
          </div>
        )}

        {(hasOrganizerInfo || hasVenueInfo) && (
          <div className={`grid grid-cols-1 gap-4 ${hasOrganizerInfo && hasVenueInfo ? 'sm:grid-cols-2' : ''}`}>
            {hasOrganizerInfo && (
              <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center gap-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <User size={17} strokeWidth={2.3} />
                  </span>
                  <h2 className="font-display text-base font-bold text-ink-900">Organized by {event.organizer_name || 'the tournament organizer'}</h2>
                </div>
                <div className="flex flex-wrap gap-4">
                  {(event.contacts || []).map((c, i) => {
                    const Icon = CONTACT_ICONS[c.type] || Globe;
                    return (
                      <span key={i} className="flex items-center gap-1.5 text-sm text-ink-600">
                        <Icon size={14} className="text-ink-400" /> {c.value}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {hasVenueInfo && (
              <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
                <div className="mb-3 flex items-center gap-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <MapPin size={17} strokeWidth={2.3} />
                  </span>
                  <h2 className="font-display text-base font-bold text-ink-900">Venue</h2>
                </div>
                {event.location_address && <p className="text-sm font-semibold text-ink-800">{event.location_address}</p>}
                {event.court_type && (
                  <p className="mt-1 text-xs text-ink-500">{COURT_TYPES.find((c) => c.value === event.court_type)?.label} courts</p>
                )}
                {event.location_address && (
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location_address)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3.5 py-2 text-xs font-bold text-ink-700 transition hover:bg-ink-50"
                  >
                    <ExternalLink size={13} /> Open in Maps
                  </a>
                )}
              </div>
            )}
          </div>
        )}

        {sponsors.length > 0 && (
          <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                <Award size={17} strokeWidth={2.3} />
              </span>
              <h2 className="font-display text-base font-bold text-ink-900">Sponsors</h2>
            </div>
            <div className="flex flex-wrap items-center gap-6">
              {sponsors.map((s) =>
                s.logo_path ? (
                  <img
                    key={s.id}
                    src={getEventMediaUrl(s.logo_path)}
                    alt={s.name}
                    title={s.name}
                    className="h-10 max-w-[140px] object-contain grayscale opacity-70 transition hover:grayscale-0 hover:opacity-100"
                  />
                ) : (
                  <span key={s.id} className="rounded-full bg-ink-50 px-3 py-1.5 text-xs font-bold text-ink-600">
                    {s.name}
                  </span>
                )
              )}
            </div>
          </div>
        )}
      </main>

      <div
        aria-hidden={categoriesInView}
        className={`fixed inset-x-0 bottom-0 z-10 border-t border-ink-100 bg-white px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none lg:hidden ${
          categoriesInView ? 'pointer-events-none translate-y-full' : ''
        }`}
      >
        <a href="#divisions" tabIndex={categoriesInView ? -1 : undefined} className="block rounded-full bg-brand-600 px-5 py-2.5 text-center text-sm font-bold text-white shadow-sm transition hover:bg-brand-700">
          {registerLabel}
        </a>
      </div>

      {selectedCategory && (
        <CategoryDetailModal
          cat={selectedCategory}
          count={counts.find((c) => c.category_id === selectedCategory.id)}
          linkBase={linkBase}
          closed={event.status === 'finished'}
          myReg={myRegsByCategory[selectedCategory.id]}
          onClose={() => setSelectedCategoryId(null)}
        />
      )}

      {qrModalOpen && (
        <Suspense fallback={null}>
          <ShareEventQrModal event={event} shareUrl={window.location.href} onClose={() => setQrModalOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}

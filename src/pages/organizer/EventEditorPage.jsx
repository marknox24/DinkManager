import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Award,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudUpload,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  Gavel,
  ImagePlus,
  Contact as ContactIcon,
  ListChecks,
  Lock,
  MapPin,
  MessageCircleQuestion,
  Plus,
  QrCode,
  Sparkles,
  Trash2,
  Trophy,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { copyToClipboard } from '../../utils/clipboard';
import HintsTour from '../../components/ui/HintsTour';
import {
  createCategory,
  createRegistrationField,
  createUmpire,
  deleteCategory,
  deleteRegistrationField,
  deleteUmpire,
  listCategories,
  listRegistrationFields,
  listUmpires,
  updateCategory,
  updateEvent,
  updateRegistrationField,
  uploadCoverPhoto,
  uploadEventMedia,
  getEventMediaUrl,
  generateUniqueSlug,
} from '../../data/eventsApi';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useEventAccess } from '../../context/EventAccessContext';
import OrganizerLayout from '../../components/organizer/OrganizerLayout';
import CategoryEditor from '../../components/organizer/CategoryEditor';
import RegistrationFieldEditor from '../../components/organizer/RegistrationFieldEditor';
import ContactsEditor from '../../components/organizer/ContactsEditor';
import FormField, { inputClass, textareaClass } from '../../components/ui/FormField';
import Select from '../../components/ui/Select';
import Switch from '../../components/ui/Switch';
import RequestDateChangeModal from '../../components/organizer/RequestDateChangeModal';
import ContactAdminModal from '../../components/organizer/ContactAdminModal';
import { formatDateRange } from '../../utils/format';
import ImageDropzone from '../../components/ui/ImageDropzone';
import BannerFocalPointPicker from '../../components/organizer/BannerFocalPointPicker';
import AccordionItem from '../../components/ui/Accordion';
import FormattableTextarea from '../../components/ui/FormattableTextarea';
import FaqEditor from '../../components/organizer/FaqEditor';
import { parseFaqItems, serializeFaqItems } from '../../utils/faq';
import { COURT_TYPES } from '../../data/constants';
import { PLAN_LIMITS } from '../../data/plans';

// Lazy: pulls in qrcode + html-to-image, deferred until the organizer
// actually opens the share modal (same reasoning as the Brackets List
// export's lazy modal elsewhere in the app).
const ShareEventQrModal = lazy(() => import('../../components/organizer/ShareEventQrModal'));

const STATUS_OPTIONS = ['upcoming', 'ongoing', 'finished', 'cancelled', 'rescheduled'];

const STEPS = [
  { id: 'basics', label: 'Basics', icon: MapPin },
  { id: 'contact', label: 'Contact', icon: ContactIcon },
  { id: 'details', label: 'Description', icon: FileText },
  { id: 'categories', label: 'Categories', icon: Trophy },
  { id: 'logistics', label: 'Logistics', icon: QrCode },
  { id: 'registration', label: 'Registration', icon: ListChecks },
];

// Steps that must be filled in before the event can be published — drives
// the amber dot on the step tab so it's visible at a glance from anywhere
// in the wizard, not just when togglePublish blocks you.
const STEP_REQUIREMENTS = {
  categories: (categories) => categories.length === 0,
  logistics: (_categories, umpires) => umpires.length === 0,
};

const TOUR_STEPS = [
  { target: 'steps-nav', title: 'Set up in a few steps', body: 'Move through Basics, Contact, Description, Categories, Logistics and Registration to fully set up your event.' },
  { target: 'step-categories', title: 'Add categories', body: 'Add at least one category — players pick one when they register. Required before you can publish.' },
  { target: 'step-logistics', title: 'Add your umpires', body: "Under Logistics, add the officials running matches. Also required before you can publish." },
  { target: 'publish-button', title: 'Publish when ready', body: 'Once categories and umpires are set up, publish to make your event live for players to find and register.' },
];

function StepHeader({ title, subtitle }) {
  return (
    <div className="mb-5">
      <h2 className="font-display text-lg font-bold text-ink-900">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-ink-500">{subtitle}</p>}
    </div>
  );
}

export default function EventEditorPage() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const { user, isAdmin } = useAuth();
  const { event, setEvent, refreshEvent } = useEventAccess();

  const [loaded, setLoaded] = useState(false);
  const [categories, setCategories] = useState([]);
  // Only the category just added via "Add category" opens expanded by
  // default — every other category card starts collapsed, since with many
  // categories a fully-expanded list turns into a long, hard-to-scan scroll.
  const [newCategoryId, setNewCategoryId] = useState(null);
  const [fields, setFields] = useState([]);
  const [umpires, setUmpires] = useState([]);
  const [umpireName, setUmpireName] = useState('');
  const [saveStatus, setSaveStatus] = useState('saved');
  // ?step=categories (from the Overview setup guide) opens that step.
  const [searchParams] = useSearchParams();
  const [step, setStep] = useState(() => Math.max(0, STEPS.findIndex((st) => st.id === searchParams.get('step'))));
  const [uploadingCover, setUploadingCover] = useState(false);
  const [uploadingQr, setUploadingQr] = useState(false);
  // Read once at mount rather than calling Date.now() directly in the render
  // body — this only needs to reflect "now" as of whenever the page loaded/
  // last re-rendered from real data changes, not tick live.
  const [now] = useState(() => Date.now());
  const [requestChangeOpen, setRequestChangeOpen] = useState(false);
  const [contactAdminOpen, setContactAdminOpen] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Shared by every plan-limit block point in this page (categories, courts)
  // — offers "Upgrade Event" (navigates to this event's Settings page and
  // opens its Upgrade Plan modal, via the ?upgrade=1 query param) or
  // "Cancel", instead of a dead-end toast the organizer has no next step
  // from.
  const promptUpgrade = async (title, message) => {
    const go = await confirm({ title, message, confirmLabel: 'Upgrade Event', danger: false });
    if (go) navigate(`/events/${eventId}/settings?upgrade=1`);
  };

  useEffect(() => {
    Promise.all([listCategories(eventId), listRegistrationFields(eventId), listUmpires(eventId)])
      .then(([cats, flds, umps]) => {
        setCategories(cats);
        setFields(flds);
        setUmpires(umps);
        setLoaded(true);
      })
      .catch((e) => {
        pushToast(e.message, 'error');
        navigate('/dashboard');
      });
  }, [eventId, navigate, pushToast]);

  const saveField = async (patch) => {
    setEvent((prev) => ({ ...prev, ...patch }));
    setSaveStatus('saving');
    try {
      const saved = await updateEvent(eventId, patch);
      // The database may add a suffix to a requested slug that another
      // organizer's (hidden) event already uses — show the one it stored.
      if ('slug' in patch && saved?.slug && saved.slug !== patch.slug) {
        setEvent((prev) => ({ ...prev, slug: saved.slug }));
      }
      setSaveStatus('saved');
    } catch (e) {
      setSaveStatus('error');
      pushToast(e.message, 'error');
      // The optimistic patch above is now sitting in the shared context
      // event, which every other page under this event reads from — revert
      // it to the real server value rather than letting a failed save
      // propagate a wrong value around the app.
      refreshEvent().catch(() => {});
    }
  };

  // A native date input fires onChange while the year is still being typed
  // ("2" → "0002-10-24" → … → "2026-10-24"). Saving those intermediates
  // once wrote year 0002 as an event's end date, which made the event look
  // long-finished and tripped the 48-hour date lock before the typing was
  // done. So only a complete, sane date is committed; anything else is left
  // alone and the field snaps back to the saved value on blur.
  const isSaneDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 2000 && Number(v.slice(0, 4)) <= 2100;
  const saveDate = (field, value, { optional = false } = {}) => {
    if (!value) {
      if (optional) saveField({ [field]: null });
      return;
    }
    if (!isSaneDate(value)) return;
    if (field === 'start_date' && event.end_date && value > event.end_date) return;
    if (field === 'end_date' && event.start_date && value < event.start_date) return;
    saveField({ [field]: value });
  };
  const revertDateIfUnsaved = (field) => (e) => {
    const saved = event[field] || '';
    if (e.target.value !== saved) e.target.value = saved;
  };

  const togglePublish = async () => {
    if (!event.is_published) {
      if (categories.length === 0) {
        pushToast('Add at least one category before publishing', 'error');
        setStep(3);
        return;
      }
      if (umpires.length === 0) {
        pushToast('Add at least one umpire before publishing', 'error');
        setStep(4);
        return;
      }
    }
    const patch = { is_published: !event.is_published };
    // Every event starts life as "Untitled Tournament" with a matching
    // placeholder slug that never followed later renames — so publish is
    // the moment to give the public URL real words (better for Google and
    // for people reading a shared link). Only while it's still the
    // placeholder — a real slug is never touched. (Caveat: republishing an
    // older event that went live under a placeholder slug moves its URL.)
    const trimmedName = (event.name || '').trim();
    if (!event.is_published && event.slug?.startsWith('untitled-tournament') && trimmedName && trimmedName.toLowerCase() !== 'untitled tournament') {
      try {
        patch.slug = await generateUniqueSlug(trimmedName);
      } catch {
        // Keep the placeholder slug rather than block publishing.
      }
    }
    await saveField(patch);
    pushToast(event.is_published ? 'Event unpublished' : 'Event published — the public page is live', 'success');
  };

  const addCategory = async () => {
    if (event.status === 'finished') {
      pushToast('This event is finished and locked — categories can no longer be edited.', 'error');
      return;
    }
    const limit = event.entitlement_categories;
    if (limit != null && categories.length >= limit) {
      await promptUpgrade('Category limit reached', `Your ${PLAN_LIMITS[event.plan].label} plan allows up to ${limit} categor${limit === 1 ? 'y' : 'ies'} for this event.`);
      return;
    }
    try {
      const cat = await createCategory(
        eventId,
        // Round Robin (the default format below) and Double Round Robin both
        // want a knockout stage after pools far more often than not, so new
        // categories start with it already on, with a real, valid ladder
        // (4 pools, A×C/B×D, top 2 advance — the same fallback
        // PlayoffStagesEditor itself opens to) rather than just the flag —
        // playoff_enabled=true with no pool pairs derives an "Invalid setup"
        // ladder, which would be a broken-looking default. The organizer can
        // still turn it off or reshape it in the Playoffs section. Never
        // overrides an existing saved category's own choice; this only
        // affects a freshly created one.
        {
          name: `Category ${categories.length + 1}`,
          match_type: 'Singles',
          format: 'Round Robin',
          fee_amount: 0,
          fee_currency: 'PHP',
          playoff_enabled: true,
          playoff_pool_count: 4,
          playoff_pool_pairs: [
            ['A', 'C'],
            ['B', 'D'],
          ],
        },
        categories.length
      );
      setCategories((prev) => [...prev, cat]);
      setNewCategoryId(cat.id);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const saveCategory = async (cat) => {
    if (event.status === 'finished') {
      pushToast('This event is finished and locked — categories can no longer be edited.', 'error');
      return;
    }
    try {
      await updateCategory(cat.id, {
        name: cat.name,
        match_type: cat.match_type,
        format: cat.format,
        fee_amount: cat.fee_amount,
        fee_currency: cat.fee_currency,
        max_slots: cat.max_slots,
        ...('registration_closed' in cat ? { registration_closed: !!cat.registration_closed } : {}),
        prize_champion: cat.prize_champion,
        prize_runner_up: cat.prize_runner_up,
        prize_second_runner_up: cat.prize_second_runner_up,
        description: cat.description,
        image_path: cat.image_path,
        qualification: cat.qualification,
        qualification_notes: cat.qualification_notes,
        disqualification_notes: cat.disqualification_notes,
        estimated_match_minutes: cat.estimated_match_minutes,
        playoff_enabled: cat.playoff_enabled,
        playoff_pool_count: cat.playoff_pool_count,
        playoff_advance_per_pool: cat.playoff_advance_per_pool,
        playoff_pool_pairs: cat.playoff_pool_pairs,
        playoff_third_place: cat.playoff_third_place,
        playoff_semifinal_seeding: cat.playoff_semifinal_seeding,
        playoff_semifinal_pairing: cat.playoff_semifinal_pairing,
        playoff_points_metric: cat.playoff_points_metric,
        ...('playoff_preset' in cat ? { playoff_preset: cat.playoff_preset || null } : {}),
        ...('playoff_semifinal_pairs' in cat ? { playoff_semifinal_pairs: cat.playoff_semifinal_pairs || null } : {}),
        ...('tie_breakers' in cat ? { tie_breakers: cat.tie_breakers || null } : {}),
        ...('umpire_settings' in cat ? { umpire_settings: cat.umpire_settings || null } : {}),
        ...('elim_grand_final_reset' in cat ? { elim_grand_final_reset: cat.elim_grand_final_reset !== false } : {}),
        ...('elim_style' in cat ? { elim_style: cat.elim_style === 'split' ? 'split' : 'classic' } : {}),
        ...('elim_split_grand_final' in cat ? { elim_split_grand_final: cat.elim_split_grand_final !== false } : {}),
        ...('elim_lower_prize' in cat ? { elim_lower_prize: (cat.elim_lower_prize || '').trim().slice(0, 40) || null } : {}),
        ...('random_partner' in cat ? { random_partner: !!cat.random_partner && /doubles/i.test(cat.match_type || '') } : {}),
        ...('partner_balance' in cat ? { partner_balance: !!cat.partner_balance } : {}),
        ...('team_roster_max' in cat ? { team_roster_max: Math.min(6, Math.max(4, Number(cat.team_roster_max) || 6)) } : {}),
        ...('ask_rating' in cat ? { ask_rating: ['optional', 'required'].includes(cat.ask_rating) ? cat.ask_rating : 'off' } : {}),
        ...('partner_levels' in cat ? { partner_levels: Array.isArray(cat.partner_levels) && cat.partner_levels.length ? cat.partner_levels : null } : {}),
        ...('partner_blocked' in cat ? { partner_blocked: Array.isArray(cat.partner_blocked) && cat.partner_blocked.length ? cat.partner_blocked : null } : {}),
      });
      setCategories((prev) => prev.map((c) => (c.id === cat.id ? cat : c)));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const removeCategory = async (cat) => {
    if (event.status === 'finished') {
      pushToast('This event is finished and locked — categories can no longer be edited.', 'error');
      return;
    }
    const ok = await confirm({ title: `Delete "${cat.name}"?`, message: 'This also removes any registrations already made for this category.', confirmLabel: 'Delete category' });
    if (!ok) return;
    try {
      await deleteCategory(cat.id);
      setCategories((prev) => prev.filter((c) => c.id !== cat.id));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const addField = async () => {
    try {
      const field = await createRegistrationField(eventId, { label: 'New question', field_type: 'text', required: false }, fields.length);
      setFields((prev) => [...prev, field]);
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const saveRegField = async (field) => {
    try {
      await updateRegistrationField(field.id, { label: field.label, field_type: field.field_type, required: field.required });
      setFields((prev) => prev.map((f) => (f.id === field.id ? field : f)));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const removeField = async (field) => {
    const ok = await confirm({ title: `Remove "${field.label}"?`, confirmLabel: 'Remove', danger: true, message: 'Players will no longer be asked this question.' });
    if (!ok) return;
    try {
      await deleteRegistrationField(field.id);
      setFields((prev) => prev.filter((f) => f.id !== field.id));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const addUmpire = async () => {
    const trimmed = umpireName.trim();
    if (!trimmed) return;
    if (umpires.some((u) => u.name.toLowerCase() === trimmed.toLowerCase())) {
      pushToast('That umpire is already on the list', 'error');
      return;
    }
    try {
      const u = await createUmpire(eventId, trimmed);
      setUmpires((prev) => [...prev, u]);
      setUmpireName('');
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const removeUmpire = async (u) => {
    const ok = await confirm({ title: `Remove ${u.name}?`, confirmLabel: 'Remove', message: 'They will no longer appear as an available umpire for this event.' });
    if (!ok) return;
    try {
      await deleteUmpire(u.id);
      setUmpires((prev) => prev.filter((x) => x.id !== u.id));
    } catch (e) {
      pushToast(e.message, 'error');
    }
  };

  const handleCoverUpload = async (file) => {
    if (!file) return;
    setUploadingCover(true);
    try {
      const { path } = await uploadCoverPhoto(eventId, file);
      await saveField({ cover_photo_path: path });
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setUploadingCover(false);
    }
  };

  const handleQrUpload = async (file) => {
    if (!file) return;
    setUploadingQr(true);
    try {
      const { path } = await uploadEventMedia(eventId, file);
      await saveField({ payment_qr_path: path });
    } catch (err) {
      pushToast(err.message, 'error');
    } finally {
      setUploadingQr(false);
    }
  };

  const removeQr = () => saveField({ payment_qr_path: null });

  const copyPublicLink = async () => {
    const url = `${window.location.origin}/e/${event.slug}`;
    const ok = await copyToClipboard(url);
    pushToast(ok ? 'Public link copied' : 'Could not copy link', ok ? 'success' : 'error');
  };

  // Mirrors events_update_owner's with check in schema.sql: 48h after
  // end_date, the database refuses to change start_date/end_date/status for
  // an organizer/staff update, so this is a UI convenience (disable +
  // explain) rather than the actual enforcement — the exact cutoff the
  // server computes may differ by a few hours from this client-side
  // estimate (end_date has no time component), but a save attempt right at
  // that boundary would still be safely rejected server-side either way.
  // The product owner is never locked out here — is_admin_user() is a full
  // escape from that same with check, on any event they can already open —
  // so this stays false whenever isAdmin is true, whether it's their own
  // event or one they're helping an organizer with.
  const datesLocked = !isAdmin && Boolean(event?.end_date && now > new Date(event.end_date).getTime() + 48 * 60 * 60 * 1000);

  if (!loaded) {
    return (
      <OrganizerLayout backTo="/dashboard" backLabel="Dashboard">
        <div className="py-16 text-center text-sm text-ink-400">Loading event…</div>
      </OrganizerLayout>
    );
  }

  return (
    <OrganizerLayout backTo="/dashboard" backLabel="Dashboard">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-ink-900">{event.name || 'Untitled Tournament'}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-500">
              <span className={`flex items-center gap-1 ${saveStatus === 'error' ? 'text-rose-600' : 'text-ink-400'}`}>
                {saveStatus === 'saving' ? <CloudUpload size={12} className="animate-pulse-soft" /> : <Cloud size={12} />}
                {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'error' ? 'Save failed' : 'Saved'}
              </span>
              {event.is_published && event.visibility !== 'private' && (
                <>
                  <span>&middot;</span>
                  <button onClick={copyPublicLink} className="flex items-center gap-1 font-semibold text-brand-600">
                    <Copy size={11} /> Copy public link
                  </button>
                  <a href={`/e/${event.slug}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-semibold text-brand-600">
                    <ExternalLink size={11} /> View
                  </a>
                </>
              )}
              {event.is_published && event.visibility === 'private' && (
                <>
                  <span>&middot;</span>
                  <span className="flex items-center gap-1 font-semibold text-ink-400">Private — manage the share link in Settings</span>
                </>
              )}
              {event.is_published && (
                <>
                  <span>&middot;</span>
                  <button onClick={() => setQrModalOpen(true)} className="flex items-center gap-1 font-semibold text-brand-600">
                    <QrCode size={11} /> Share QR
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => navigate(`/events/${eventId}/manage`)}
              className="rounded-full border border-ink-200 px-4 py-2.5 text-sm font-bold text-ink-700 transition hover:bg-ink-100"
            >
              Manage players
            </button>
            {event.is_published ? (
              <span data-tour="publish-button" className="flex items-center gap-1 rounded-full bg-emerald-50 py-1 pl-3 pr-1 text-sm font-bold text-emerald-700">
                <span className="h-2 w-2 rounded-full bg-emerald-500" /> Published
                <button onClick={togglePublish} className="ml-1 rounded-full px-2.5 py-1.5 text-xs font-bold text-ink-500 transition hover:bg-white hover:text-ink-800">
                  Unpublish
                </button>
              </span>
            ) : (
              <button
                data-tour="publish-button"
                onClick={togglePublish}
                className="rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97]"
              >
                Publish event
              </button>
            )}
          </div>
        </div>

        {/* Six equal columns, number + label, so every step is always in view
            (the old pill row scrolled "Registration" off the edge). An amber
            dot marks a step that still needs something before publishing. */}
        <nav data-tour="steps-nav" aria-label="Setup steps" className="mb-2 grid sm:mb-6 grid-cols-6 gap-1 rounded-2xl border border-ink-100 bg-white p-1.5 shadow-sm">
          {STEPS.map((s, i) => {
            const active = i === step;
            const done = i < step;
            const missingRequired = STEP_REQUIREMENTS[s.id]?.(categories, umpires);
            return (
              <button
                key={s.id}
                data-tour={s.id === 'categories' ? 'step-categories' : s.id === 'logistics' ? 'step-logistics' : undefined}
                onClick={() => setStep(i)}
                aria-current={active ? 'step' : undefined}
                className={`relative flex min-w-0 flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] font-bold transition-colors sm:text-xs ${
                  active ? 'bg-ink-900 text-white' : done ? 'text-brand-700 hover:bg-brand-50' : 'text-ink-500 hover:bg-ink-50'
                }`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] ${
                    active ? 'bg-white text-ink-900' : done ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-500'
                  }`}
                >
                  {done ? <Check size={12} strokeWidth={3} /> : i + 1}
                </span>
                <span className="hidden w-full truncate text-center sm:block">{s.label}</span>
                {missingRequired && (
                  <span title="Needed before publishing" className="absolute right-2 top-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white" />
                )}
              </button>
            );
          })}
        </nav>
        <p className="mb-5 px-1 text-sm font-bold text-ink-700 sm:hidden">
          Step {step + 1} of {STEPS.length} · {STEPS[step].label}
        </p>

        <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm sm:p-6">
          {step === 0 && (
            <>
              <StepHeader title="Event basics" subtitle="Name, dates, status and location" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField label="Tournament name" className="sm:col-span-2">
                  <input defaultValue={event.name} onBlur={(e) => saveField({ name: e.target.value })} className={inputClass} />
                </FormField>
                {!datesLocked && (
                  <FormField label="Status">
                    <Select value={event.status} onChange={(e) => saveField({ status: e.target.value })} className={inputClass}>
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s[0].toUpperCase() + s.slice(1)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                )}
                <FormField
                  label="Plan"
                  hint={
                    // Only the event's owner can buy an upgrade for it; Business
                    // is the top tier and a finished event is locked.
                    user?.id === event.organizer_id && event.plan !== 'business' && event.status !== 'finished' ? (
                      <Link
                        to={`/events/${eventId}/settings?upgrade=1`}
                        className="inline-flex items-center gap-1 text-xs font-bold text-brand-600 hover:text-brand-700"
                      >
                        <Sparkles size={12} /> Upgrade this event's plan →
                      </Link>
                    ) : (
                      'Set per event — plans are upgraded from Settings.'
                    )
                  }
                >
                  <div className="flex items-center gap-2.5 rounded-xl border border-ink-200 bg-ink-50 px-3.5 py-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-brand-600 ring-1 ring-ink-200">
                      <CreditCard size={14} />
                    </span>
                    <div className="min-w-0 leading-tight">
                      <div className="text-sm font-bold text-ink-800">{(PLAN_LIMITS[event.plan] ?? PLAN_LIMITS.free).label}</div>
                      <div className="text-xs text-ink-500">
                        Up to {event.entitlement_categories ?? 'unlimited'} {event.entitlement_categories === 1 ? 'category' : 'categories'} &middot;{' '}
                        {event.entitlement_players_per_category} players or teams each &middot; {event.entitlement_courts}{' '}
                        {event.entitlement_courts === 1 ? 'court' : 'courts'}
                      </div>
                    </div>
                  </div>
                </FormField>
                <FormField label="Location / address" className="sm:col-span-2">
                  <input
                    defaultValue={event.location_address || ''}
                    onBlur={(e) => saveField({ location_address: e.target.value })}
                    placeholder="Court name, street, city"
                    className={inputClass}
                  />
                </FormField>
                {!datesLocked && (
                  <div className="flex items-center gap-2 border-t border-ink-100 pt-4 sm:col-span-2">
                    <Calendar size={13} className="text-ink-400" />
                    <span className="text-xs font-bold uppercase tracking-wide text-ink-400">Event dates</span>
                  </div>
                )}
                {datesLocked ? (
                  <div className="sm:col-span-2 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                    <div className="flex items-start gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                        <Lock size={16} strokeWidth={2.3} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold uppercase tracking-wide text-amber-700">Event dates</div>
                        <div className="mt-0.5 font-display text-base font-bold text-ink-900">{formatDateRange(event.start_date, event.end_date)}</div>
                        <div className="mt-1 flex items-center gap-1.5 text-xs font-bold text-amber-800">
                          <Lock size={11} /> Dates frozen
                        </div>
                        <p className="mt-2 text-sm text-amber-900">
                          Your event dates and status are locked to protect player registrations, tournament schedules and event information. This
                          happens automatically 48 hours after an event's listed end date.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            onClick={() => setRequestChangeOpen(true)}
                            className="rounded-full bg-amber-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-amber-700"
                          >
                            Request a Date Change
                          </button>
                          <button
                            onClick={() => setContactAdminOpen(true)}
                            className="flex items-center gap-1 rounded-full border border-amber-300 px-3.5 py-1.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100"
                          >
                            <MessageCircleQuestion size={12} /> Contact Admin
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <FormField label="Start date">
                      <input type="date" defaultValue={event.start_date || ''} onChange={(e) => saveDate('start_date', e.target.value)} onBlur={revertDateIfUnsaved('start_date')} className={inputClass} />
                    </FormField>
                    <FormField label="End date">
                      <input type="date" defaultValue={event.end_date || ''} onChange={(e) => saveDate('end_date', e.target.value)} onBlur={revertDateIfUnsaved('end_date')} className={inputClass} />
                    </FormField>
                  </>
                )}
                <FormField label="Registration opens" hint="Optional — shown to players on the public page.">
                  <input
                    type="date"
                    defaultValue={event.registration_open_date || ''}
                    onChange={(e) => saveDate('registration_open_date', e.target.value, { optional: true })}
                    onBlur={revertDateIfUnsaved('registration_open_date')}
                    className={inputClass}
                  />
                </FormField>
                <FormField label="Registration closes" hint="Optional — shown to players on the public page.">
                  <input
                    type="date"
                    defaultValue={event.registration_close_date || ''}
                    onChange={(e) => saveDate('registration_close_date', e.target.value, { optional: true })}
                    onBlur={revertDateIfUnsaved('registration_close_date')}
                    className={inputClass}
                  />
                </FormField>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <StepHeader title="Organizer contact" subtitle="Shown to players on the public event page" />
              <div className="flex flex-col gap-4">
                <FormField label="Organizer / club name">
                  <input defaultValue={event.organizer_name || ''} onBlur={(e) => saveField({ organizer_name: e.target.value })} className={inputClass} />
                </FormField>
                <FormField label="Contact details" hint="Up to 3 — phone, email, or website.">
                  <ContactsEditor contacts={event.contacts || []} onChange={(contacts) => saveField({ contacts })} />
                </FormField>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <StepHeader title="Description, rules & policies" subtitle="General tournament information shown to every player" />
              <div className="flex flex-col gap-4">
                <FormField label="Cover photo" hint="Shown at the top of your public page and as a preview on your dashboard.">
                  <ImageDropzone
                    imagePath={event.cover_photo_path}
                    getUrl={getEventMediaUrl}
                    onUpload={handleCoverUpload}
                    uploading={uploadingCover}
                    className="h-32 w-full sm:w-56"
                    emptyIcon={ImagePlus}
                    emptyLabel="Upload photo"
                  />
                  {event.cover_photo_path && !uploadingCover && (
                    <div className="mt-3">
                      <BannerFocalPointPicker
                        imageUrl={getEventMediaUrl(event.cover_photo_path)}
                        focalX={event.cover_photo_focal_x ?? 50}
                        focalY={event.cover_photo_focal_y ?? 50}
                        onChange={(x, y) => saveField({ cover_photo_focal_x: x, cover_photo_focal_y: y })}
                      />
                    </div>
                  )}
                </FormField>
                <div className="flex flex-col gap-2.5">
                  <AccordionItem
                    title="Tournament description"
                    subtitle="Overview, purpose, divisions, dates, and the player experience."
                    defaultOpen
                    filled={!!event.description}
                  >
                    <FormattableTextarea
                      defaultValue={event.description || ''}
                      onBlur={(e) => saveField({ description: e.target.value })}
                      placeholder="Welcome players to a weekend of competitive pickleball! Describe the vibe, skill levels welcome, and what makes this tournament worth signing up for."
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Rules & regulations"
                    subtitle="How matches are scored, formats, conduct, and forfeits."
                    filled={!!event.rules}
                  >
                    <textarea
                      defaultValue={event.rules || ''}
                      onBlur={(e) => saveField({ rules: e.target.value })}
                      placeholder={'1. Matches are best-of-3 games to 11, win by 2.\n2. Players must check in 15 minutes before their scheduled match.\n3. USAPA/official paddle and ball specs apply.\n4. No-shows after a 10-minute grace period forfeit the match.'}
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Venue-specific guidelines"
                    subtitle="Parking, court assignments, spectator areas, and facility policies."
                    filled={!!event.venue_guidelines}
                  >
                    <textarea
                      defaultValue={event.venue_guidelines || ''}
                      onBlur={(e) => saveField({ venue_guidelines: e.target.value })}
                      placeholder="Parking is available on-site. Indoor court shoes only (no marking soles). Spectators must stay behind the fence line. Food and drinks allowed in the lobby only."
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Schedule of play"
                    subtitle="Check-in, opening remarks, start times, breaks, and awards."
                    filled={!!event.schedule}
                  >
                    <textarea
                      defaultValue={event.schedule || ''}
                      onBlur={(e) => saveField({ schedule: e.target.value })}
                      placeholder={'7:00 AM - Check-in opens\n8:00 AM - Opening remarks\n8:30 AM - Pool play begins\n1:00 PM - Lunch break\n2:00 PM - Bracket play\n5:00 PM - Awards ceremony'}
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="FAQ"
                    subtitle="Answers to common questions, shown to players as an expandable list."
                    optional
                    filled={!!event.faq}
                  >
                    <FaqEditor items={parseFaqItems(event.faq)} onChange={(items) => saveField({ faq: serializeFaqItems(items) })} />
                  </AccordionItem>
                  <AccordionItem
                    title="Prize pool"
                    subtitle="Overall prizes across the tournament — per-division prizes are set on each category in the next step."
                    filled={!!event.prize_pool}
                  >
                    <FormattableTextarea
                      defaultValue={event.prize_pool || ''}
                      onBlur={(e) => saveField({ prize_pool: e.target.value })}
                      placeholder={'Total cash prize pool: $2,000 across all divisions.\nChampion and runner-up medals for every division.\nSpecial award for Most Improved Player.'}
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Cancellation / rain policy"
                    subtitle="What happens if the event is delayed, paused, or cancelled."
                    filled={!!event.cancellation_policy}
                  >
                    <FormattableTextarea
                      defaultValue={event.cancellation_policy || ''}
                      onBlur={(e) => saveField({ cancellation_policy: e.target.value })}
                      placeholder={'In case of rain or unsafe court conditions, matches may be paused, rescheduled, or moved indoors at the organizer’s discretion. If the event is fully cancelled, players will be notified by email at least 2 hours before the scheduled start.'}
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Refund policy"
                    subtitle="Refund tiers based on how close to the event a player cancels."
                    filled={!!event.refund_policy}
                  >
                    <FormattableTextarea
                      defaultValue={event.refund_policy || ''}
                      onBlur={(e) => saveField({ refund_policy: e.target.value })}
                      placeholder={'Full refund up to 7 days before the event.\n50% refund within 3-6 days before the event.\nNo refund within 48 hours of the event, except for a full tournament cancellation.'}
                      className={textareaClass}
                    />
                  </AccordionItem>
                  <AccordionItem
                    title="Announcements"
                    subtitle="Anything else players should know before they register."
                    optional
                    filled={!!event.announcements}
                  >
                    <FormattableTextarea
                      defaultValue={event.announcements || ''}
                      onBlur={(e) => saveField({ announcements: e.target.value })}
                      placeholder="Bring your own paddle and a spare ball. Free water stations available courtside. Livestream link will be posted here closer to the event."
                      className={textareaClass}
                    />
                  </AccordionItem>
                </div>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <StepHeader title="Categories" subtitle="What players sign up for. Add one for each group that plays separately, e.g. Men's Doubles 3.5 or Women's Singles Open." />
              {categories.length > 0 && (
                <ol className="mb-4 grid grid-cols-1 gap-2 rounded-2xl bg-brand-50/60 p-3 text-xs text-ink-700 sm:grid-cols-3">
                  <li className="flex gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[10px] font-extrabold text-white">1</span>
                    <span>Tap <b>Edit</b> on a category to open it.</span>
                  </li>
                  <li className="flex gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[10px] font-extrabold text-white">2</span>
                    <span>Check its name, format, how many can join, and the fee.</span>
                  </li>
                  <li className="flex gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[10px] font-extrabold text-white">3</span>
                    <span>Optional, for round robin: add a <b>knockout stage</b> (semifinals and a final).</span>
                  </li>
                </ol>
              )}
              {(() => {
                const noKnockout = categories.filter((c) => /round robin/i.test(c.format || '') && !c.playoff_enabled);
                return noKnockout.length > 0 ? (
                  <div className="mb-3 flex items-start gap-2 rounded-xl border border-ink-200 bg-white px-3.5 py-2.5 text-xs text-ink-700">
                    <Award size={14} className="mt-px shrink-0 text-brand-600" />
                    <span>
                      <b>Optional:</b> {noKnockout.length === 1 ? `"${noKnockout[0].name}" has` : `${noKnockout.length} categories have`} no knockout stage, so the group standings are the final result. That's fine. Open{' '}
                      {noKnockout.length === 1 ? 'it' : 'each one'} and tap <b>Set up knockout stage</b> if you want quarterfinals, semifinals and a final.
                    </span>
                  </div>
                ) : null;
              })()}
              <div className="flex flex-col gap-3">
                {categories.map((cat) => (
                  <CategoryEditor
                    key={cat.id}
                    eventId={eventId}
                    category={cat}
                    onSave={saveCategory}
                    onDelete={() => removeCategory(cat)}
                    defaultOpen={cat.id === newCategoryId}
                  />
                ))}
                {categories.length === 0 && (
                  <div className="flex items-center gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
                    <Award size={14} /> Add at least one category before publishing.
                  </div>
                )}
                {(() => {
                  const limit = event.entitlement_categories;
                  const atLimit = limit != null && categories.length >= limit;
                  return (
                    <>
                      {/* Not disabled at the limit — clicking still works, it just
                          routes through addCategory's own promptUpgrade dialog
                          instead of silently doing nothing. */}
                      <button
                        onClick={addCategory}
                        className="flex w-full items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-brand-200 px-4 py-3.5 text-sm font-bold text-brand-700 transition hover:border-brand-300 hover:bg-brand-50 active:scale-[0.99]"
                      >
                        <Plus size={15} /> {categories.length === 0 ? 'Add your first category' : 'Add another category'}
                      </button>
                      {atLimit && (
                        <p className="text-xs text-ink-400">
                          {PLAN_LIMITS[event.plan].label} plan limit of {limit} categor{limit === 1 ? 'y' : 'ies'} reached for this event.
                        </p>
                      )}
                    </>
                  );
                })()}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              <StepHeader title="Logistics & media" subtitle="Courts, officiating and payment info" />
              <div className="flex flex-col gap-6">
                <div>
                  <div className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                    <MapPin size={12} /> Venue & courts
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <FormField label="Available courts" hint={`Your ${PLAN_LIMITS[event.plan]?.label ?? 'Free Trial'} plan allows up to ${event.entitlement_courts} for this event.`}>
                      <input
                        type="number"
                        min={0}
                        max={event.entitlement_courts ?? undefined}
                        defaultValue={event.num_courts ?? ''}
                        onBlur={async (e) => {
                          const n = e.target.value === '' ? null : parseInt(e.target.value, 10);
                          const limit = event.entitlement_courts;
                          if (n != null && limit != null && n > limit) {
                            e.target.value = event.num_courts ?? '';
                            await promptUpgrade('Court limit reached', `Your ${PLAN_LIMITS[event.plan].label} plan allows up to ${limit} courts for this event.`);
                            return;
                          }
                          saveField({ num_courts: n });
                        }}
                        className={inputClass}
                      />
                    </FormField>
                    <FormField label="Court type" hint="Shown to players on the tournament page.">
                      <Select value={event.court_type || ''} onChange={(e) => saveField({ court_type: e.target.value || null })} className={inputClass}>
                        <option value="">Not specified</option>
                        {COURT_TYPES.map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                  </div>
                </div>

                <div className="border-t border-ink-100 pt-6">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                      <Gavel size={12} /> Officiating
                    </div>
                    {umpires.length === 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">Required to publish</span>}
                  </div>
                  <FormField hint="Officials available to run matches — you can rename or remove them later from the Umpires tab.">
                    <div className="mb-3 flex gap-2">
                      <input
                        value={umpireName}
                        onChange={(e) => setUmpireName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addUmpire())}
                        placeholder="Umpire name"
                        className={inputClass}
                      />
                      <button
                        onClick={addUmpire}
                        className="flex shrink-0 items-center gap-1.5 rounded-xl bg-brand-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-brand-700"
                      >
                        <Plus size={14} /> Add
                      </button>
                    </div>
                    {umpires.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {umpires.map((u) => (
                          <span key={u.id} className="flex items-center gap-1.5 rounded-full bg-violet-50 py-1.5 pl-3 pr-1.5 text-xs font-semibold text-violet-700">
                            <Gavel size={11} /> {u.name}
                            <button onClick={() => removeUmpire(u)} title="Remove" className="flex h-4 w-4 items-center justify-center rounded-full text-violet-400 hover:bg-violet-100 hover:text-violet-700">
                              <Trash2 size={10} />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
                        <Gavel size={14} /> Add at least one umpire before publishing.
                      </div>
                    )}
                  </FormField>
                </div>

                <div className="border-t border-ink-100 pt-6">
                  <div className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-ink-400">
                    <QrCode size={12} /> Payment
                  </div>
                  <FormField label="Payment QR / instructions image" hint="Shown to players during registration so they know how to pay.">
                    <ImageDropzone
                      imagePath={event.payment_qr_path}
                      getUrl={getEventMediaUrl}
                      onUpload={handleQrUpload}
                      uploading={uploadingQr}
                      onRemove={removeQr}
                      className="h-32 w-32"
                      emptyIcon={QrCode}
                      emptyLabel="No image yet"
                    />
                  </FormField>
                </div>
              </div>
            </>
          )}

          {step === 5 && (
            <>
              <StepHeader title="Player registration" subtitle="What players fill in after picking a category" />
              <p className="mb-3 text-xs text-ink-500">Every player gives their name and phone number. Choose what else to ask:</p>
              {[
                {
                  key: 'require_email',
                  title: 'Ask for an email address',
                  body: 'Needed so players can get updates by email. Turn off if many of your players have no email.',
                },
                {
                  key: 'require_id_photo',
                  title: 'Ask for an ID photo of each player',
                  body: 'Players upload a photo of an ID so you can confirm who they are. Turn off for friendly or club events.',
                },
              ].map((row) => (
                <div key={row.key} className="mb-3 flex items-center justify-between gap-4 rounded-xl bg-ink-50 px-4 py-3">
                  <div>
                    <div className="text-sm font-semibold text-ink-800">{row.title}</div>
                    <div className="text-xs text-ink-500">{row.body}</div>
                  </div>
                  <Switch checked={event[row.key] !== false} onChange={(on) => saveField({ [row.key]: on })} />
                </div>
              ))}
              <div className="mb-6 flex items-center justify-between gap-4 rounded-xl bg-ink-50 px-4 py-3">
                <div>
                  <div className="text-sm font-semibold text-ink-800">Require a Facebook or social media profile</div>
                  <div className="text-xs text-ink-500">
                    Players must link a public profile for each player on the entry, so you can look into their history. When off, the registration form doesn’t ask for it.
                  </div>
                </div>
                <Switch checked={!!event.require_social_profile} onChange={(on) => saveField({ require_social_profile: on })} />
              </div>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-500">Extra questions</h3>
              <div className="flex flex-col gap-2">
                {fields.map((f) => (
                  <RegistrationFieldEditor key={f.id} field={f} onSave={saveRegField} onDelete={() => removeField(f)} />
                ))}
                <button
                  onClick={addField}
                  className="flex w-fit items-center gap-1.5 rounded-full bg-brand-50 px-4 py-2 text-xs font-bold text-brand-700 transition hover:bg-brand-100"
                >
                  <Plus size={13} /> Add question
                </button>
              </div>
              <p className="mt-4 text-xs text-ink-500">
                T-shirt sizes and shirt photos are in{' '}
                <Link to={`/events/${eventId}/settings`} className="font-semibold text-brand-700 hover:underline">
                  Settings → Registration
                </Link>
                .
              </p>
            </>
          )}

          <div className="mt-6 flex items-center justify-between border-t border-ink-100 pt-4">
            <button
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              disabled={step === 0}
              className="flex items-center gap-1 rounded-full px-3.5 py-2 text-xs font-bold text-ink-500 transition hover:bg-ink-100 disabled:opacity-0"
            >
              <ChevronLeft size={14} /> Back
            </button>
            <span className="text-[11px] font-semibold text-ink-400">
              Step {step + 1} of {STEPS.length}
            </span>
            {step < STEPS.length - 1 ? (
              <button
                onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
                className="flex items-center gap-1 rounded-full bg-ink-900 px-4 py-2 text-xs font-bold text-white transition hover:bg-ink-800"
              >
                Next: {STEPS[step + 1].label} <ChevronRight size={14} />
              </button>
            ) : (
              <button
                onClick={event.is_published ? () => navigate(`/events/${eventId}/overview`) : togglePublish}
                className="flex items-center gap-1 rounded-full bg-brand-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-brand-700 active:scale-[0.97]"
              >
                {event.is_published ? (
                  <>
                    Done — back to Overview <ChevronRight size={14} />
                  </>
                ) : (
                  'Publish event'
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {user && <HintsTour steps={TOUR_STEPS} storageKey={`dm_event_editor_tour_seen_${user.id}`} />}

      {requestChangeOpen && <RequestDateChangeModal event={event} onClose={() => setRequestChangeOpen(false)} onSubmitted={() => setRequestChangeOpen(false)} />}
      {contactAdminOpen && <ContactAdminModal event={event} onClose={() => setContactAdminOpen(false)} onSubmitted={() => setContactAdminOpen(false)} />}
      {qrModalOpen && (
        <Suspense fallback={null}>
          <ShareEventQrModal event={event} onClose={() => setQrModalOpen(false)} />
        </Suspense>
      )}
    </OrganizerLayout>
  );
}

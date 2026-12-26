import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Copy, IdCard, Loader2, Receipt, Shuffle, UploadCloud, Users } from 'lucide-react';
import {
  getEventMediaUrl,
  getPublicEventRoster,
  listCategories,
  listCategoryCounts,
  noteRosterChanged,
  submitRegistration,
  uploadRegistrationFile,
  loadPublicEventBundle,
} from '../../data/eventsApi';
import { waitlistReason } from '../../utils/waitlist';
import RegistrationStatusBadge from '../../components/player/RegistrationStatusBadge';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import FormField, { inputClass, invalidInputClass } from '../../components/ui/FormField';
import ImageDropzone from '../../components/ui/ImageDropzone';
import ProfileLinkField from '../../components/ui/ProfileLinkField';
import ShirtSizeField from '../../components/public/ShirtSizeField';
import { offeredShirtSizes } from '../../utils/shirtSizes';
import { MAX_UPLOAD_LABEL } from '../../utils/uploadLimits';
import QualificationPanel from '../../components/public/QualificationPanel';
import { renderRichText } from '../../utils/richText';
import { isValidProfileUrl, normalizeProfileUrl } from '../../utils/socialProfile';
import { rememberRegistration, statusPath } from '../../utils/refunds';
import { copyToClipboard } from '../../utils/clipboard';
import LevelPicker from '../../components/public/LevelPicker';
import { blockedOf, blockedPairMessage, entryLevels } from '../../utils/partnerLevels';
import LoadingScreen from '../../components/ui/LoadingScreen';
import TeamRosterEditor from '../../components/teams/TeamRosterEditor';
import { isTeamEvent, normalizeRoster, rosterMax, rosterProblems, starterRoster } from '../../utils/teamRoster';

// Organizers use the link to look into a player's history, which they can't
// do on a private profile. When the event requires the link, the notice says
// the registration depends on it; when it's optional, it only asks that a
// link given be public (the organizer never made it a condition).
function ProfilePublicNotice({ required }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-900">
      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
      <div>
        <p className="font-bold">{required ? 'Make your profile public' : 'If you add a profile link'}</p>
        {required ? (
          <p className="mt-0.5 leading-relaxed">
            Set your Facebook (or other social media) profile to <span className="font-bold">Public</span>. The organizer checks it to confirm your
            registration. If it can&apos;t be opened, your registration will not be confirmed.
          </p>
        ) : (
          <p className="mt-0.5 leading-relaxed">
            Set the profile to <span className="font-bold">Public</span> so the organizer can open it.
          </p>
        )}
      </div>
    </div>
  );
}

export default function RegisterPage() {
  const { slug, token } = useParams();
  const [searchParams] = useSearchParams();
  const { pushToast } = useToast();
  const { user, profile } = useAuth();
  const isPlayer = profile?.role === 'player';
  const linkBase = token ? `/t/${token}` : `/e/${slug}`;

  const [event, setEvent] = useState(undefined);
  const [categories, setCategories] = useState([]);
  const [counts, setCounts] = useState([]);
  const [fields, setFields] = useState([]);
  // Arriving with ?category=X (from the division modal's "Register for this
  // division" button) means the category choice is already made — skip the
  // redundant re-pick and land straight on the form. A bare /register link
  // (no category param) still starts at the category-picker step.
  const [rawStep, setStep] = useState(searchParams.get('category') ? 1 : 0);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // The new registration's id, made here so the player gets a private
  // status link without the (anonymous) insert having to read the row back.
  const [registrationId, setRegistrationId] = useState(null);

  const [categoryId, setCategoryId] = useState(searchParams.get('category') || '');
  const [player1Name, setPlayer1Name] = useState('');
  const [player2Name, setPlayer2Name] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [clubName, setClubName] = useState('');
  const [address, setAddress] = useState('');
  const [player1Profile, setPlayer1Profile] = useState('');
  const [player2Profile, setPlayer2Profile] = useState('');
  const [customValues, setCustomValues] = useState({});
  const [uploadingField, setUploadingField] = useState(null);
  const [player1PhotoPath, setPlayer1PhotoPath] = useState(null);
  const [player1PhotoPreviewUrl, setPlayer1PhotoPreviewUrl] = useState(null);
  const [uploadingPlayer1Photo, setUploadingPlayer1Photo] = useState(false);
  const [player2PhotoPath, setPlayer2PhotoPath] = useState(null);
  const [player2PhotoPreviewUrl, setPlayer2PhotoPreviewUrl] = useState(null);
  const [uploadingPlayer2Photo, setUploadingPlayer2Photo] = useState(false);
  const [termsAgreed, setTermsAgreed] = useState(false);
  const [player1Shirt, setPlayer1Shirt] = useState('');
  const [player2Shirt, setPlayer2Shirt] = useState('');
  const [rating, setRating] = useState('');
  const [level, setLevel] = useState('');
  const [level2, setLevel2] = useState('');
  // Team Event: the players under the team name (blank rows allowed).
  const [rosterRows, setRosterRows] = useState(starterRoster);
  const [paymentProofPath, setPaymentProofPath] = useState(null);
  const [paymentProofPreviewUrl, setPaymentProofPreviewUrl] = useState(null);
  const [uploadingPaymentProof, setUploadingPaymentProof] = useState(false);
  const [duplicateError, setDuplicateError] = useState(null);
  const [checkingDuplicate, setCheckingDuplicate] = useState(false);
  // The step on which the player pressed Next/Submit with something still
  // missing. Missing fields are highlighted only from then on, and only on
  // that step: moving to another step starts it clean.
  const [errorStep, setErrorStep] = useState(null);
  const formRef = useRef(null);

  useEffect(() => {
    loadPublicEventBundle(token ? { token } : { slug }, ['fields'])
      .then(({ event: ev, categories: cats, fields: flds }) => {
        setEvent(ev);
        setCategories(cats);
        setFields(flds);
        // Fresh from the database, not the CDN-cached bundle (which can lag a
        // few minutes), so a just-closed or just-filled category shows as
        // waiting list. The database trigger has the final say either way.
        Promise.all([listCategories(ev.id), listCategoryCounts(ev.id)])
          .then(([freshCats, freshCounts]) => {
            setCategories(freshCats);
            setCounts(freshCounts);
          })
          .catch(() => {});
      })
      .catch(() => setEvent(null));
  }, [slug, token]);

  useEffect(() => {
    if (isPlayer && user?.email && !email) setEmail(user.email);
  }, [isPlayer, user?.email, email]);

  // Clears a stale "already registered" message the moment the player
  // changes the name(s) or category it was about — never leaves a
  // resolved-but-still-displayed error sitting on screen.
  useEffect(() => {
    setDuplicateError(null);
  }, [player1Name, player2Name, categoryId]);

  const activeCountFor = (catId) => counts.find((c) => c.category_id === catId)?.active_count || 0;
  const selectedCategory = categories.find((c) => c.id === categoryId);
  // Waiting-list sign-ups give their details but don't pay — the organizer
  // collects payment directly if a spot opens up.
  const isWaitlist = Boolean(waitlistReason(selectedCategory, activeCountFor(categoryId)));

  const steps = useMemo(() => {
    const s = ['Category', 'Your details'];
    if (fields.length > 0) s.push('More info');
    if (event?.payment_qr_path && !isWaitlist) s.push('Payment');
    return s;
  }, [fields.length, event, isWaitlist]);

  // Switching to a waiting-list category drops the Payment step; never let
  // the index point past the end.
  const step = Math.min(rawStep, steps.length - 1);

  // A random partner category is a doubles event entered one person at a
  // time: the organizer draws partners later, so the form asks for one player.
  const isRandomPartner = Boolean(selectedCategory?.random_partner);
  const isDoubles = /doubles/i.test(selectedCategory?.match_type || '') && !isRandomPartner;
  // A Team Event signs up under a team name with its players listed below
  // it. Players may be left for later (the status link edits them), but a
  // name twice or too many players must be fixed first.
  const isTeam = isTeamEvent(selectedCategory);
  const teamMax = rosterMax(selectedCategory);
  const askRating = isRandomPartner && ['optional', 'required'].includes(selectedCategory?.ask_rating);
  const ratingRequired = askRating && selectedCategory?.ask_rating === 'required';
  const ratingValue = rating.trim() === '' ? null : Number(rating);
  const ratingOk = ratingValue == null ? !ratingRequired : Number.isFinite(ratingValue) && ratingValue >= 0 && ratingValue <= 10;
  // Skill levels inside a doubles category: each player on the form picks
  // one. A pair the organizer's rules keep apart can't sign up together.
  const levels = entryLevels(selectedCategory);
  const chosenLevel = levels.find((l) => l.name === level)?.name || '';
  const chosenLevel2 = isDoubles ? levels.find((l) => l.name === level2)?.name || '' : '';
  const pairBlocked = isDoubles ? blockedPairMessage(blockedOf(selectedCategory, levels), chosenLevel, chosenLevel2) : '';
  const levelOk = levels.length === 0 || Boolean(chosenLevel && (!isDoubles || (chosenLevel2 && !pairBlocked)));
  // Registration settings (event Settings > Registration). Each switch asks
  // for the field and requires it; switched off, the field isn't on the form
  // at all. Email and ID photos were always asked, so an event without the
  // columns keeps them.
  const askProfile = Boolean(event?.require_social_profile);
  const askEmail = event?.require_email !== false;
  const askIdPhoto = event?.require_id_photo !== false;
  const askShirt = Boolean(event?.ask_shirt_size);
  const shirtRequired = askShirt && event?.require_shirt_size !== false;
  const emailOk = !askEmail || /\S+@\S+\.\S+/.test(email);
  const teamPlayers = isTeam ? normalizeRoster(rosterRows) : [];
  const rosterBlocker = isTeam
    ? rosterProblems(rosterRows, teamMax).find((p) => /twice|at most/.test(p)) ||
      (shirtRequired && teamPlayers.some((p) => !p.shirt) ? 'Pick a T-shirt size for every player.' : '')
    : '';

  const canProceedFromStep = (i) => {
    if (steps[i] === 'Category') return !!categoryId;
    if (steps[i] === 'Your details') {
      const namesOk = isDoubles ? player1Name.trim() && player2Name.trim() : player1Name.trim();
      const photosOk = !askIdPhoto || (isDoubles ? !!player1PhotoPath && !!player2PhotoPath : !!player1PhotoPath);
      const shirtsOk = isTeam || !shirtRequired || (player1Shirt && (!isDoubles || player2Shirt));
      const profiles = isDoubles ? [player1Profile, player2Profile] : [player1Profile];
      const profilesOk = !askProfile || profiles.every((p) => isValidProfileUrl(p) && p.trim());
      return namesOk && emailOk && !!phone.trim() && photosOk && shirtsOk && profilesOk && termsAgreed && (!askRating || ratingOk) && levelOk && !rosterBlocker;
    }
    if (steps[i] === 'More info') return fields.every((f) => !f.required || (customValues[f.id] && String(customValues[f.id]).trim()));
    if (steps[i] === 'Payment') return !!paymentProofPath;
    return true;
  };

  // What's still missing on a step, as { key: message }. Mirrors
  // canProceedFromStep, which stays the rule for moving on.
  const missingFor = (label) => {
    const m = {};
    if (label === 'Category' && !categoryId) m.category = 'Choose a category to register for.';
    if (label === 'Your details') {
      if (!player1Name.trim()) m.player1Name = isTeam ? 'Enter your team name.' : isDoubles ? 'Enter player 1’s name.' : 'Enter your name.';
      if (rosterBlocker) m.roster = rosterBlocker;
      if (isDoubles && !player2Name.trim()) m.player2Name = 'Enter player 2’s name.';
      if (levels.length && !chosenLevel) m.level = isDoubles ? 'Pick player 1’s level.' : 'Pick your level.';
      if (levels.length && isDoubles && !chosenLevel2) m.level2 = 'Pick player 2’s level.';
      if (pairBlocked) m.level2 = pairBlocked;
      if (askRating && !ratingOk) m.rating = ratingValue == null ? 'Enter your rating.' : 'Enter a rating between 0 and 10, like 3.25.';
      const profiles = isDoubles ? [player1Profile, player2Profile] : [player1Profile];
      profiles.forEach((p, i) => {
        if (askProfile && (!p.trim() || !isValidProfileUrl(p))) m[`profile${i + 1}`] = true;
      });
      if (!emailOk) m.email = email.trim() ? 'Enter a valid email, like name@example.com.' : 'Enter your email address.';
      if (!phone.trim()) m.phone = 'Enter a phone number.';
      if (shirtRequired && !isTeam && !player1Shirt) m.player1Shirt = isDoubles ? 'Pick player 1’s T-shirt size.' : 'Pick your T-shirt size.';
      if (shirtRequired && isDoubles && !player2Shirt) m.player2Shirt = 'Pick player 2’s T-shirt size.';
      if (askIdPhoto && !player1PhotoPath) m.player1Photo = isTeam ? 'Upload the team captain’s ID photo.' : isDoubles ? 'Upload player 1’s ID photo.' : 'Upload a photo of your ID.';
      if (askIdPhoto && isDoubles && !player2PhotoPath) m.player2Photo = 'Upload player 2’s ID photo.';
      if (!termsAgreed) m.terms = 'Tick the box to agree to the Terms and Privacy Policy.';
    }
    if (label === 'More info') {
      fields.forEach((f) => {
        if (f.required && !(customValues[f.id] && String(customValues[f.id]).trim())) m[`field:${f.id}`] = f.field_type === 'file' ? 'Upload this file.' : 'Fill this in.';
      });
    }
    if (label === 'Payment' && !paymentProofPath) m.paymentProof = 'Upload your proof of payment.';
    return m;
  };

  // Next/Submit stay pressable. With something missing they highlight every
  // missing field and bring the first one into view, instead of sitting
  // disabled with no hint why.
  const attempt = (action) => {
    if (canProceedFromStep(step)) return action();
    setErrorStep(step);
    requestAnimationFrame(() => {
      const first = formRef.current?.querySelector('[data-invalid="true"], [aria-invalid="true"]');
      if (!first) return;
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      first.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
      const input = first.matches('input, textarea') ? first : first.querySelector('input[type="text"], input[type="email"], input[type="tel"], input[type="url"], input:not([type])');
      input?.focus({ preventScroll: true });
    });
  };

  const handleFileChange = async (field, file) => {
    if (!file) return;
    setUploadingField(field.id);
    try {
      const { path } = await uploadRegistrationFile(event.id, file);
      setCustomValues((prev) => ({ ...prev, [field.id]: path }));
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setUploadingField(null);
    }
  };

  // Previews are a local object URL from the File itself, never a fetched
  // signed URL — the registration-uploads bucket's read policy only allows
  // the organizer/staff to read back a registration's files, never the
  // anonymous player who just uploaded them, so calling
  // getRegistrationFileUrl() here would 404 ("Object not found", Storage's
  // generic error for both "missing" and "not allowed"). The upload itself
  // still goes through normally; only the preview source changes.
  const handlePlayer1PhotoChange = async (file) => {
    if (!file) return;
    setPlayer1PhotoPreviewUrl(URL.createObjectURL(file));
    setUploadingPlayer1Photo(true);
    try {
      const { path } = await uploadRegistrationFile(event.id, file);
      setPlayer1PhotoPath(path);
    } catch (e) {
      pushToast(e.message, 'error');
      setPlayer1PhotoPreviewUrl(null);
    } finally {
      setUploadingPlayer1Photo(false);
    }
  };

  const handlePlayer2PhotoChange = async (file) => {
    if (!file) return;
    setPlayer2PhotoPreviewUrl(URL.createObjectURL(file));
    setUploadingPlayer2Photo(true);
    try {
      const { path } = await uploadRegistrationFile(event.id, file);
      setPlayer2PhotoPath(path);
    } catch (e) {
      pushToast(e.message, 'error');
      setPlayer2PhotoPreviewUrl(null);
    } finally {
      setUploadingPlayer2Photo(false);
    }
  };

  const handlePaymentProofChange = async (file) => {
    if (!file) return;
    setPaymentProofPreviewUrl(URL.createObjectURL(file));
    setUploadingPaymentProof(true);
    try {
      const { path } = await uploadRegistrationFile(event.id, file);
      setPaymentProofPath(path);
    } catch (e) {
      pushToast(e.message, 'error');
      setPaymentProofPreviewUrl(null);
    } finally {
      setUploadingPaymentProof(false);
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : null;
    try {
      await submitRegistration({
        ...(id ? { id } : {}),
        event_id: event.id,
        category_id: categoryId,
        player_name: player1Name.trim(),
        player2_name: isDoubles ? player2Name.trim() : null,
        ...(askRating && ratingValue != null ? { player_rating: Math.round(ratingValue * 100) / 100 } : {}),
        ...(chosenLevel ? { player_level: chosenLevel } : {}),
        ...(chosenLevel2 ? { player2_level: chosenLevel2 } : {}),
        ...(isTeam ? { roster: teamPlayers.map((p) => (askShirt ? p : { name: p.name, gender: p.gender })) } : {}),
        player_email: email.trim() || null,
        phone: phone.trim(),
        club_name: clubName.trim() || null,
        address: address.trim() || null,
        player_social_url: askProfile ? normalizeProfileUrl(player1Profile) : null,
        player2_social_url: askProfile && isDoubles ? normalizeProfileUrl(player2Profile) : null,
        custom_field_values: customValues,
        player_id: isPlayer ? user.id : null,
        photo_path: askIdPhoto ? player1PhotoPath : null,
        ...(askShirt && !isTeam ? { player1_shirt_size: player1Shirt || null, player2_shirt_size: isDoubles ? player2Shirt || null : null } : {}),
        player2_photo_path: askIdPhoto && isDoubles ? player2PhotoPath : null,
        payment_proof_path: isWaitlist ? null : paymentProofPath,
      });
      noteRosterChanged(event.id);
      if (id) {
        setRegistrationId(id);
        rememberRegistration({
          id,
          eventId: event.id,
          linkBase,
          categoryName: selectedCategory?.name || '',
          names: `${player1Name.trim()}${isDoubles && player2Name.trim() ? ` & ${player2Name.trim()}` : ''}`,
        });
      }
      setSubmitted(true);
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // A courtesy check, not the enforcement — the registrations table has its
  // own trigger (check_registration_duplicate_player in schema.sql) that's
  // the real gate, since registration is anonymous and two tabs submitting
  // at once could otherwise both pass a client-side check. This just saves
  // a player from filling out the whole form (ID photo, payment proof...)
  // only to find out at the very end that they already registered — reads
  // the same public, non-denied roster the "Registered Players" tab uses,
  // so it can never see who was denied (that shouldn't block a retry).
  const handleNext = async () => {
    if (steps[step] !== 'Your details') {
      setStep(step + 1);
      return;
    }
    setDuplicateError(null);
    setCheckingDuplicate(true);
    try {
      const roster = await getPublicEventRoster(event.id, categoryId);
      const norm = (s) => (s || '').trim().toLowerCase();
      const p1 = norm(player1Name);
      const p2 = isDoubles ? norm(player2Name) : '';
      const dup = roster.find((r) => {
        const rp1 = norm(r.player_name);
        const rp2 = norm(r.player2_name);
        return rp1 === p1 || (p2 && rp1 === p2) || (rp2 && rp2 === p1) || (p2 && rp2 && rp2 === p2);
      });
      if (dup) {
        setDuplicateError(
          `${dup.player_name}${dup.player2_name ? ` & ${dup.player2_name}` : ''} is already registered for ${selectedCategory?.name || 'this category'}.`
        );
        return;
      }
    } catch {
      // Roster check failed (offline, etc.) — don't block the player on a
      // courtesy check; the trigger still catches a real duplicate at submit.
    } finally {
      setCheckingDuplicate(false);
    }
    setStep(step + 1);
  };

  if (event === undefined) {
    return <LoadingScreen label="Loading sign-up form" />;
  }
  if (event === null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f3f6f8] px-4 text-center text-sm text-ink-500">
        Event not found or not published.
      </div>
    );
  }

  // Mirrors registrations_insert_public's with check in schema.sql (status
  // <> 'finished') — this is the UI half, so a stale/bookmarked/shared
  // register link shows a clear reason instead of a form that would fail
  // to submit. A signed-out visitor lands here from PublicEventPage.jsx's
  // own gating too, but a direct link needs its own check.
  if (event.status === 'finished') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f3f6f8] px-4">
        <div className="w-full max-w-md rounded-3xl border border-ink-100 bg-white p-8 text-center shadow-sm">
          <h1 className="font-display text-lg font-bold text-ink-900">Registration closed</h1>
          <p className="mt-2 text-sm text-ink-600">
            <strong>{event.name}</strong> has already ended, so registration is no longer open.
          </p>
          <Link to={linkBase} className="mt-5 inline-block text-sm font-semibold text-brand-600">
            ← Back to event page
          </Link>
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f3f6f8] px-4">
        <div className="w-full max-w-md rounded-3xl border border-ink-100 bg-white p-8 text-center shadow-sm">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
            <CheckCircle2 size={24} />
          </span>
          <h1 className="mt-4 font-display text-xl font-bold text-ink-900">{isWaitlist ? "You're on the waiting list" : "You're registered!"}</h1>
          <p className="mt-2 text-sm text-ink-600">
            {isTeam ? `Team ${player1Name}` : player1Name}
            {isDoubles && player2Name ? ` & ${player2Name}` : ''}, your {isWaitlist ? 'waiting-list entry' : 'registration'} for{' '}
            <strong>{selectedCategory?.name}</strong> in {event.name} has been submitted.
          </p>
          <div className="mt-3 flex items-center justify-center gap-1.5 text-xs font-bold text-ink-500">
            Status: <RegistrationStatusBadge status={isWaitlist ? 'waitlisted' : 'pending'} />
          </div>
          <p className="mt-3 text-xs text-ink-400">
            {isWaitlist
              ? 'No payment needed now. The organizer will contact you if a spot opens up.'
              : 'The organizer will review your registration and confirm your spot.'}
          </p>
          {!isWaitlist && selectedCategory?.fee_amount > 0 && (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
              Fee: {selectedCategory.fee_amount} {selectedCategory.fee_currency}.{' '}
              {event.payment_qr_path
                ? 'If you haven’t paid yet, use the payment details from the last step.'
                : 'The organizer will tell you how and when to pay.'}
            </p>
          )}
          {registrationId && (
            <div className="mt-5 rounded-2xl bg-brand-50 p-4 text-left ring-1 ring-brand-100">
              <p className="text-sm font-bold text-ink-900">Check your status anytime</p>
              <p className="mt-0.5 text-xs text-ink-600">
                Save this link. It shows if you’re confirmed, waitlisted or refunded, even if the player list is hidden.
                {isTeam && ' You can also add or change your team’s players there.'}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Link
                  to={statusPath(linkBase, registrationId)}
                  className="rounded-full bg-brand-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-brand-700"
                >
                  View my status
                </Link>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(`${window.location.origin}${statusPath(linkBase, registrationId)}`);
                    pushToast(ok ? 'Status link copied' : 'Could not copy the link', ok ? 'success' : 'error');
                  }}
                  className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-bold text-ink-700 ring-1 ring-ink-200 transition hover:bg-ink-50"
                >
                  <Copy size={13} /> Copy link
                </button>
              </div>
            </div>
          )}
          <Link to={linkBase} className="mt-5 inline-block text-sm font-semibold text-brand-600">
            ← Back to event page
          </Link>
        </div>
      </div>
    );
  }

  const currentLabel = steps[step];
  const showErrors = errorStep === step;
  const missing = showErrors ? missingFor(currentLabel) : {};
  const missingCount = Object.keys(missing).length;
  const fieldClass = (key) => `${inputClass} ${missing[key] ? invalidInputClass : ''}`;

  return (
    <div className="min-h-screen bg-[#f3f6f8] px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-lg">
        <Link to={linkBase} className="mb-4 inline-block text-xs font-semibold text-ink-500 hover:text-ink-800">
          ← {event.name}
        </Link>

        {/* Where am I, and what am I signing up for: the step in words
            (not only the bar) and the chosen category with its fee. */}
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <p className="text-xs font-bold text-ink-700">
            Step {step + 1} of {steps.length}
          </p>
          {selectedCategory && currentLabel !== 'Category' && (
            <p className="min-w-0 truncate text-xs font-semibold text-ink-600">
              {selectedCategory.name} · {isWaitlist ? 'Waiting list' : selectedCategory.fee_amount > 0 ? `${selectedCategory.fee_amount} ${selectedCategory.fee_currency}` : 'Free'}
            </p>
          )}
        </div>
        <div className="mb-5 flex items-center gap-1.5" aria-hidden="true">
          {steps.map((s, i) => (
            <div key={s} className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-brand-600' : 'bg-ink-200'}`} />
          ))}
        </div>

        <div ref={formRef} className="rounded-3xl border border-ink-100 bg-white p-6 shadow-sm">
          <h1 className="mb-4 font-display text-lg font-bold text-ink-900">{currentLabel}</h1>

          {currentLabel === 'Category' && missing.category && (
            <p role="alert" data-invalid="true" className="mb-3 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
              {missing.category}
            </p>
          )}

          {currentLabel === 'Category' && (
            <div className="flex flex-col gap-2">
              {categories.map((cat) => {
                const selected = categoryId === cat.id;
                const catWaitlist = waitlistReason(cat, activeCountFor(cat.id));
                return (
                  <div
                    key={cat.id}
                    className={`overflow-hidden rounded-xl border transition-colors ${
                      selected ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-300' : 'border-ink-200 hover:bg-ink-50'
                    }`}
                  >
                    <button type="button" onClick={() => setCategoryId(cat.id)} className="flex w-full items-center gap-3 p-3 text-left text-sm">
                      {cat.image_path && (
                        <img
                          src={getEventMediaUrl(cat.image_path)}
                          alt=""
                          className={`h-10 w-10 shrink-0 rounded-lg object-cover ${catWaitlist && !selected ? 'opacity-55 grayscale' : ''}`}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className={`truncate font-semibold text-ink-900 ${catWaitlist && !selected ? 'opacity-55' : ''}`}>{cat.name}</span>
                          {catWaitlist && (
                            <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                              {catWaitlist === 'closed' ? 'Closed · waiting list' : 'Full · waiting list'}
                            </span>
                          )}
                        </div>
                        <div className={`text-xs text-ink-500 ${catWaitlist && !selected ? 'opacity-55' : ''}`}>
                          {cat.random_partner ? `${cat.match_type} · random partner` : cat.match_type} &middot; {catWaitlist ? 'No payment for the waiting list' : cat.fee_amount > 0 ? `${cat.fee_amount} ${cat.fee_currency}` : 'Free'}
                        </div>
                      </div>
                      <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform ${selected ? 'rotate-180' : ''}`} />
                    </button>
                    <div className="grid transition-[grid-template-rows] duration-200 ease-out" style={{ gridTemplateRows: selected ? '1fr' : '0fr' }}>
                      <div className="overflow-hidden">
                        {(cat.image_path || cat.description) && (
                          <div className="px-3 pb-3">
                            {cat.image_path && <img src={getEventMediaUrl(cat.image_path)} alt="" className="mb-2 h-28 w-full rounded-lg object-cover" />}
                            {cat.description && <div className="whitespace-pre-line text-xs text-ink-600">{renderRichText(cat.description)}</div>}
                          </div>
                        )}
                        {((cat.qualification || []).length > 0 || cat.qualification_notes || cat.disqualification_notes) && (
                          <div className="px-3 pb-3">
                            <QualificationPanel
                              qualification={cat.qualification || []}
                              qualificationNotes={cat.qualification_notes}
                              disqualificationNotes={cat.disqualification_notes}
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {currentLabel === 'Your details' && (
            <div className="flex flex-col gap-4">
              {isWaitlist && (
                <div className="rounded-xl border border-violet-200 bg-violet-50 px-3.5 py-2.5 text-xs text-violet-800">
                  <span className="font-bold">You&apos;re joining the waiting list for {selectedCategory?.name}.</span> Registration for this category is{' '}
                  {selectedCategory?.registration_closed ? 'closed' : 'full'}. Just fill in your details — no payment needed now. The organizer will
                  contact you if a spot opens up.
                </div>
              )}
              {isDoubles && (
                <div className="flex items-center gap-2 rounded-xl bg-brand-50 px-3.5 py-2.5 text-xs font-semibold text-brand-700">
                  <Users size={14} /> {selectedCategory?.match_type} — enter both players on the team.
                </div>
              )}
              {isTeam && (
                <div className="flex items-center gap-2 rounded-xl bg-brand-50 px-3.5 py-2.5 text-xs font-semibold text-brand-700">
                  <Users size={14} className="shrink-0" /> Team Event: enter your team name and players. At least 2 men and 2 women, up to {teamMax}{' '}
                  players.
                </div>
              )}
              {isRandomPartner && (
                <div className="flex items-center gap-2 rounded-xl bg-brand-50 px-3.5 py-2.5 text-xs font-semibold text-brand-700">
                  <Shuffle size={14} className="shrink-0" /> Random partner — register just yourself. Your partner is drawn by the organizer before
                  play.
                </div>
              )}
              <FormField
                label={isTeam ? 'Team name' : isDoubles ? 'Player 1 name' : 'Full name'}
                required
                hint={isTeam ? 'Shown on the match list and scoreboard, e.g. Team Rivera.' : undefined}
                error={missing.player1Name}
              >
                <input
                  value={player1Name}
                  onChange={(e) => setPlayer1Name(e.target.value)}
                  autoComplete={isTeam ? 'off' : 'name'}
                  autoCapitalize="words"
                  aria-invalid={Boolean(missing.player1Name)}
                  className={fieldClass('player1Name')}
                />
              </FormField>
              {isTeam && (
                <div className="flex flex-col gap-1.5">
                  <TeamRosterEditor
                    value={rosterRows}
                    onChange={setRosterRows}
                    max={teamMax}
                    shirtSizes={askShirt ? offeredShirtSizes(event) : null}
                    error={missing.roster}
                    idPrefix="signup-roster"
                  />
                  <p className="text-[11px] text-ink-400">Don’t know everyone yet? Leave them blank and add them later from your status link.</p>
                </div>
              )}
              {levels.length > 0 && (
                <LevelPicker
                  levels={levels}
                  value={chosenLevel}
                  onChange={setLevel}
                  error={missing.level}
                  {...(isDoubles ? { label: 'Player 1 level', hint: '' } : {})}
                />
              )}
              {isDoubles && (
                <FormField label="Player 2 name" required error={missing.player2Name}>
                  <input
                    value={player2Name}
                    onChange={(e) => setPlayer2Name(e.target.value)}
                    autoComplete="off"
                    autoCapitalize="words"
                    aria-invalid={Boolean(missing.player2Name)}
                    className={fieldClass('player2Name')}
                  />
                </FormField>
              )}
              {isDoubles && levels.length > 0 && (
                <LevelPicker
                  levels={levels}
                  value={chosenLevel2}
                  onChange={setLevel2}
                  error={missing.level2 || pairBlocked}
                  label="Player 2 level"
                  hint="Pick the level each player really plays at. The organizer may adjust it."
                />
              )}
              {askProfile && (
                <>
                  <ProfilePublicNotice required />
                  <ProfileLinkField
                    label={isTeam ? 'Team captain’s Facebook or social media profile' : isDoubles ? 'Player 1 Facebook or social media profile' : 'Facebook or social media profile'}
                    value={player1Profile}
                    onChange={setPlayer1Profile}
                    required
                    hint="Required"
                    checkNow={showErrors}
                  />
                  {isDoubles && (
                    <ProfileLinkField
                      label="Player 2 Facebook or social media profile"
                      value={player2Profile}
                      onChange={setPlayer2Profile}
                      required
                      hint="Required"
                      checkNow={showErrors}
                    />
                  )}
                </>
              )}
              {duplicateError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {duplicateError}
                </div>
              )}
              {askEmail && (
                <FormField label={isTeam ? 'Team captain’s email' : 'Email'} required error={missing.email}>
                  <input type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={Boolean(missing.email)} className={fieldClass('email')} />
                </FormField>
              )}
              <FormField
                label={isTeam ? 'Team captain’s phone number' : 'Phone number'}
                required
                hint="Required — the fastest way for the organizer to reach you."
                error={missing.phone}
              >
                <input type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={Boolean(missing.phone)} className={fieldClass('phone')} />
              </FormField>
              {askRating && (
                <FormField
                  label="Your rating"
                  required={ratingRequired}
                  error={missing.rating}
                  hint="Your DUPR or club rating, like 3.25. Used to balance partners."
                >
                  <input
                    value={rating}
                    onChange={(e) => setRating(e.target.value.replace(/[^0-9.]/g, ''))}
                    inputMode="decimal"
                    placeholder="e.g. 3.25"
                    aria-invalid={Boolean(missing.rating)}
                    className={fieldClass('rating')}
                  />
                </FormField>
              )}
              <FormField label="Club name" hint="Optional — helps the organizer balance brackets.">
                <input value={clubName} onChange={(e) => setClubName(e.target.value)} autoComplete="organization" className={inputClass} />
              </FormField>
              <FormField label="Address" hint="Optional">
                <input value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" className={inputClass} />
              </FormField>
              {askShirt && !isTeam && (
                <ShirtSizeField
                  sizes={offeredShirtSizes(event)}
                  photos={event.shirt_photos || []}
                  required={shirtRequired}
                  isDoubles={isDoubles}
                  player1={player1Shirt}
                  player2={player2Shirt}
                  onPlayer1={setPlayer1Shirt}
                  onPlayer2={setPlayer2Shirt}
                  errors={{ player1: missing.player1Shirt, player2: missing.player2Shirt }}
                />
              )}
              {askIdPhoto && (
                <>
                <FormField
                  label={isTeam ? 'Team captain’s ID photo' : isDoubles ? 'Player 1 ID photo' : 'ID photo'}
                  required
                  hint="Required — for identity confirmation."
                  error={missing.player1Photo}
                >
                  <ImageDropzone
                    invalid={Boolean(missing.player1Photo)}
                    imagePath={player1PhotoPath}
                    getUrl={() => player1PhotoPreviewUrl}
                    onUpload={handlePlayer1PhotoChange}
                    uploading={uploadingPlayer1Photo}
                    onRemove={() => {
                      setPlayer1PhotoPath(null);
                      setPlayer1PhotoPreviewUrl(null);
                    }}
                    className="h-32 w-full"
                    emptyIcon={IdCard}
                    emptyLabel="Choose photo"
                  />
                </FormField>
                {isDoubles && (
                  <FormField
                    label="Player 2 ID photo"
                    required
                    hint="Required — for identity confirmation."
                    error={missing.player2Photo}
                  >
                    <ImageDropzone
                      invalid={Boolean(missing.player2Photo)}
                      imagePath={player2PhotoPath}
                      getUrl={() => player2PhotoPreviewUrl}
                      onUpload={handlePlayer2PhotoChange}
                      uploading={uploadingPlayer2Photo}
                      onRemove={() => {
                        setPlayer2PhotoPath(null);
                        setPlayer2PhotoPreviewUrl(null);
                      }}
                      className="h-32 w-full"
                      emptyIcon={IdCard}
                      emptyLabel="Choose photo"
                    />
                  </FormField>
                )}
                </>
              )}
              <label
                data-invalid={missing.terms ? 'true' : undefined}
                className={`flex items-start gap-2 rounded-xl text-sm transition-colors duration-150 ${
                  missing.terms ? '-mx-2.5 bg-rose-50 px-2.5 py-2 text-rose-700' : 'text-ink-600'
                }`}
              >
                <input
                  type="checkbox"
                  checked={termsAgreed}
                  onChange={(e) => setTermsAgreed(e.target.checked)}
                  aria-invalid={Boolean(missing.terms)}
                  className={`mt-0.5 h-4 w-4 shrink-0 rounded text-brand-600 focus:ring-brand-400 ${missing.terms ? 'border-rose-400' : 'border-ink-300'}`}
                />
                <span>
                  <span aria-hidden="true" className="text-rose-500">
                    *{' '}
                  </span>
                  I agree to the{' '}
                  <Link to="/terms" className="font-semibold text-ink-600 hover:text-ink-900">
                    Terms
                  </Link>{' '}
                  and{' '}
                  <Link to="/privacy" className="font-semibold text-ink-600 hover:text-ink-900">
                    Privacy Policy
                  </Link>
                  .
                </span>
              </label>
            </div>
          )}

          {currentLabel === 'More info' && (
            <div className="flex flex-col gap-4">
              {fields.map((f) => (
                <FormField key={f.id} label={f.label} required={f.required} error={missing[`field:${f.id}`]}>
                  {f.field_type === 'file' ? (
                    <label
                      data-invalid={missing[`field:${f.id}`] ? 'true' : undefined}
                      className={`flex cursor-pointer items-center gap-2 rounded-xl border border-dashed px-3.5 py-3 text-xs font-semibold transition ${
                        missing[`field:${f.id}`] ? 'border-rose-400 bg-rose-50/50 text-rose-600' : 'border-ink-300 text-ink-500 hover:border-brand-400'
                      }`}
                    >
                      {uploadingField === f.id ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />}
                      {customValues[f.id] ? 'File uploaded — click to replace' : `Choose file · ${MAX_UPLOAD_LABEL}`}
                      <input type="file" className="hidden" onChange={(e) => handleFileChange(f, e.target.files?.[0])} />
                    </label>
                  ) : (
                    <input
                      type={f.field_type === 'url' ? 'url' : 'text'}
                      value={customValues[f.id] || ''}
                      onChange={(e) => setCustomValues((prev) => ({ ...prev, [f.id]: e.target.value }))}
                      aria-invalid={Boolean(missing[`field:${f.id}`])}
                      className={fieldClass(`field:${f.id}`)}
                    />
                  )}
                </FormField>
              ))}
            </div>
          )}

          {currentLabel === 'Payment' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col items-center gap-3 text-center">
                <img
                  src={getEventMediaUrl(event.payment_qr_path)}
                  alt="Payment QR"
                  className="aspect-square w-full max-w-sm rounded-2xl border border-ink-200 object-contain"
                />
                <p className="text-xs text-ink-500">Scan to pay the registration fee, then attach proof of payment below.</p>
              </div>
              <FormField
                label="Proof of payment"
                required
                hint="Required — upload a screenshot or photo of your payment confirmation."
                error={missing.paymentProof}
              >
                <ImageDropzone
                  invalid={Boolean(missing.paymentProof)}
                  imagePath={paymentProofPath}
                  getUrl={() => paymentProofPreviewUrl}
                  onUpload={handlePaymentProofChange}
                  uploading={uploadingPaymentProof}
                  onRemove={() => {
                    setPaymentProofPath(null);
                    setPaymentProofPreviewUrl(null);
                  }}
                  className="h-32 w-full"
                  emptyIcon={Receipt}
                  emptyLabel="Choose photo"
                />
              </FormField>
            </div>
          )}

          {missingCount > 0 && (
            <p role="alert" className="mt-5 flex items-center gap-1.5 text-xs font-semibold text-rose-600">
              <AlertTriangle size={13} className="shrink-0" />
              {missingCount === 1 ? 'Fill in the highlighted field to continue.' : `Fill in the ${missingCount} highlighted fields to continue.`}
            </p>
          )}

          <div className={`${missingCount > 0 ? 'mt-3' : 'mt-6'} flex items-center justify-between`}>
            <button
              onClick={() => setStep(Math.max(0, step - 1))}
              disabled={step === 0}
              className="flex items-center gap-1 rounded-full px-3 py-2 text-xs font-bold text-ink-500 disabled:opacity-0"
            >
              <ChevronLeft size={14} /> Back
            </button>
            {step < steps.length - 1 ? (
              <button
                onClick={() => attempt(handleNext)}
                disabled={checkingDuplicate}
                className="flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-ink-200 disabled:text-ink-400"
              >
                {checkingDuplicate ? <Loader2 size={14} className="animate-spin" /> : <>Next <ChevronRight size={14} /></>}
              </button>
            ) : (
              <button
                onClick={() => attempt(handleSubmit)}
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:opacity-60"
              >
                {submitting ? 'Submitting…' : isWaitlist ? 'Join waiting list' : 'Submit registration'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

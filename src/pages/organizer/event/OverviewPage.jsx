import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Activity, CheckCircle2, LayoutGrid, Users } from 'lucide-react';
import { listCategories, listRegistrations } from '../../../data/eventsApi';
import { getSetupProgress } from '../../../data/bracketsApi';
import { permissionForNavId } from '../../../data/permissions';
import SetupGuide from '../../../components/organizer/SetupGuide';
import { useToast } from '../../../context/ToastContext';
import { useEventAccess } from '../../../context/EventAccessContext';
import EventWorkspaceLayout from '../../../components/organizer/EventWorkspaceLayout';
import StatusBadge from '../../../components/organizer/StatusBadge';
import { LoadingBlock } from '../../../components/ui/LoadingScreen';

function StatTile({ icon: Icon, label, value, accent }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-ink-100 bg-white px-4 py-3 shadow-sm">
      <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${accent}`}>
        <Icon size={16} strokeWidth={2.3} />
      </span>
      <div>
        <div className="font-display text-lg font-bold leading-none text-ink-900">{value}</div>
        <div className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-ink-400">{label}</div>
      </div>
    </div>
  );
}

export default function OverviewPage() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const { can, event } = useEventAccess();
  const canSeeRegistrations = can('registrations');
  const [loaded, setLoaded] = useState(false);
  const [categories, setCategories] = useState([]);
  const [registrations, setRegistrations] = useState([]);
  const [progress, setProgress] = useState({ withBrackets: new Set(), withMatches: new Set() });

  useEffect(() => {
    // RLS would silently return 0 rows for a staffer without the
    // Registrations toggle — skip the call entirely rather than rendering
    // that as a misleading "0 players".
    Promise.all([listCategories(eventId), canSeeRegistrations ? listRegistrations(eventId) : Promise.resolve([])])
      .then(async ([cats, regs]) => {
        setCategories(cats);
        setRegistrations(regs);
        // The guide still shows if this fails — brackets/match list just read as not done.
        setProgress(await getSetupProgress(cats.map((c) => c.id)).catch(() => ({ withBrackets: new Set(), withMatches: new Set() })));
        setLoaded(true);
      })
      .catch((e) => pushToast(e.message, 'error'));
  }, [eventId, pushToast, canSeeRegistrations]);

  const pendingCount = registrations.filter((r) => r.status === 'pending').length;
  const approvedCount = registrations.filter((r) => r.status === 'approved').length;
  const canNav = (id) => can(permissionForNavId(id));
  const go = (path) => () => navigate(`/events/${eventId}/${path}`);
  const catCount = categories.length;
  const plural = (n, word) => `${n} ${n === 1 ? word : word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`}`;
  const noKnockout = categories.filter((c) => /round robin/i.test(c.format || '') && !c.playoff_enabled);
  const bracketsDone = catCount > 0 && progress.withBrackets.size >= catCount;
  const matchesDone = catCount > 0 && progress.withMatches.size >= catCount;

  const steps = [
    can('edit_event') && {
      id: 'details',
      title: 'Event details',
      what: 'Name, date and venue of your tournament.',
      status: event?.name && event?.start_date && event?.location_address ? 'done' : 'todo',
      detail: event?.start_date && event?.location_address ? null : 'Add the date and venue.',
      warn: true,
      action: 'Fill in',
      onClick: go('edit?step=basics'),
    },
    can('edit_event') && {
      id: 'categories',
      title: 'Categories',
      what: 'What players sign up for (e.g. Men’s Doubles 3.5), with the fee and how many can join.',
      // A knockout stage after round robin is optional (pool standings can be
      // the final result), so it's a tip here, never an unfinished step.
      status: catCount > 0 ? 'done' : 'todo',
      detail:
        catCount === 0
          ? null
          : noKnockout.length > 0
            ? `${plural(catCount, 'category')} · Optional: ${noKnockout.length === 1 ? `"${noKnockout[0].name}" has` : `${noKnockout.length} have`} no knockout (final rounds) yet`
            : plural(catCount, 'category'),
      warn: false,
      action: catCount > 0 ? 'Edit categories' : 'Add categories',
      onClick: go('edit?step=categories'),
    },
    can('edit_event') && {
      id: 'publish',
      title: 'Publish & open registration',
      what: 'Makes your event page public so players can find it and sign up.',
      status: event?.is_published ? 'done' : 'todo',
      detail: event?.is_published ? 'Published — players can sign up' : null,
      action: 'Publish',
      onClick: go('edit?step=registration'),
    },
    canSeeRegistrations && {
      id: 'players',
      title: 'Approve players',
      what: 'Check each sign-up (and payment) and approve who will play.',
      status: approvedCount > 0 && pendingCount === 0 ? 'done' : 'todo',
      detail:
        pendingCount > 0
          ? `${plural(pendingCount, 'sign-up')} waiting for you · ${approvedCount} approved`
          : approvedCount > 0
            ? `${approvedCount} approved`
            : 'No sign-ups yet',
      warn: pendingCount > 0,
      action: 'Review sign-ups',
      onClick: go('manage'),
    },
    canNav('brackets') && {
      id: 'brackets',
      title: 'Draw brackets',
      what: 'Split the approved players of each category into groups (brackets).',
      status: bracketsDone ? 'done' : 'todo',
      detail: catCount > 0 ? `${progress.withBrackets.size} of ${plural(catCount, 'category')} drawn` : null,
      action: 'Draw brackets',
      onClick: go('brackets'),
    },
    canNav('matchlist') && {
      id: 'matchlist',
      title: 'Create the match list',
      what: 'Makes the list of games — who plays whom, in what order, on which court.',
      status: matchesDone ? 'done' : 'todo',
      detail: catCount > 0 ? `${progress.withMatches.size} of ${plural(catCount, 'category')} ready` : null,
      action: 'Create match list',
      onClick: go('matchlist'),
    },
  ].filter(Boolean);

  const dayLinks = [
    canNav('checkin') && { id: 'checkin', title: 'Check-in', what: 'Mark players as they arrive.', onClick: go('checkin') },
    canNav('matchlist') && { id: 'schedule', title: 'Match List', what: 'Start games and enter scores.', onClick: go('matchlist') },
    canNav('preview') && { id: 'preview', title: 'TV screen', what: 'Show live scores on a big screen.', onClick: go('preview') },
  ].filter(Boolean);

  return (
    <EventWorkspaceLayout event={event}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-ink-900">Overview</h1>
          <p className="text-sm text-ink-500">Where your tournament stands, and what to do next</p>
        </div>
        {event && <StatusBadge status={event.status} />}
      </div>

      {!loaded ? (
        <LoadingBlock />
      ) : (
        <div className="flex flex-col gap-6">
          {steps.length > 0 && event?.status !== 'finished' && <SetupGuide steps={steps} dayLinks={dayLinks} />}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatTile icon={LayoutGrid} label="Categories" value={categories.length} accent="bg-brand-50 text-brand-600" />
            <StatTile icon={Users} label="Total registrations" value={canSeeRegistrations ? registrations.length : '—'} accent="bg-sky-50 text-sky-600" />
            <StatTile icon={Activity} label="Pending review" value={canSeeRegistrations ? pendingCount : '—'} accent="bg-amber-50 text-amber-600" />
            <StatTile icon={CheckCircle2} label="Approved" value={canSeeRegistrations ? approvedCount : '—'} accent="bg-violet-50 text-violet-600" />
          </div>

        </div>
      )}
    </EventWorkspaceLayout>
  );
}

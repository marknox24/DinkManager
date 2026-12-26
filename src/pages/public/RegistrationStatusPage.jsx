import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Clock, ListOrdered, Lock, Pencil, RotateCcw, XCircle } from 'lucide-react';
import { getRegistrationStatus, updateTeamRoster } from '../../data/eventsApi';
import { useToast } from '../../context/ToastContext';
import TeamRosterEditor from '../../components/teams/TeamRosterEditor';
import { ALL_SHIRT_SIZES } from '../../utils/shirtSizes';
import { genderShort, normalizeRoster, rosterProblems, rosterShortfall, starterRoster, TEAM_MIN } from '../../utils/teamRoster';
import RegistrationStatusBadge from '../../components/player/RegistrationStatusBadge';
import { formatShortDate, savedRegistrations, statusPath } from '../../utils/refunds';
import LoadingScreen from '../../components/ui/LoadingScreen';

// What each status means for the player, in plain words.
const STATUS_INFO = {
  pending: { icon: Clock, tone: 'text-amber-600 bg-amber-50', text: 'The organizer is reviewing your registration. Check back here for updates.' },
  approved: { icon: CheckCircle2, tone: 'text-brand-600 bg-brand-50', text: 'Your spot is confirmed. See you at the tournament!' },
  waitlisted: { icon: ListOrdered, tone: 'text-violet-600 bg-violet-50', text: 'You’re on the waiting list. The organizer will contact you if a spot opens up.' },
  denied: { icon: XCircle, tone: 'text-rose-600 bg-rose-50', text: 'Your registration wasn’t accepted. Contact the organizer if you have questions.' },
  refunded: { icon: RotateCcw, tone: 'text-slate-600 bg-slate-100', text: null },
};

// A player's own registration status, from the private link they got after
// registering (/e/:slug/status/:id or /t/:token/status/:id). One small
// lookup when the page opens; works even when the player list is hidden.
export default function RegistrationStatusPage() {
  const { slug, token, registrationId } = useParams();
  const linkBase = token ? `/t/${token}` : `/e/${slug}`;
  // Keyed by id so following a link to another registration shows Loading.
  const [loaded, setLoaded] = useState({ id: null, reg: undefined });
  const reg = loaded.id === registrationId ? loaded.reg : undefined;

  useEffect(() => {
    let alive = true;
    getRegistrationStatus(registrationId)
      .then((r) => alive && setLoaded({ id: registrationId, reg: r }))
      .catch(() => alive && setLoaded({ id: registrationId, reg: null }));
    return () => {
      alive = false;
    };
  }, [registrationId]);

  const others = reg ? savedRegistrations().filter((r) => r.id !== registrationId && r.linkBase === linkBase) : [];

  if (reg === undefined) {
    return <LoadingScreen label="Loading your registration" />;
  }

  const info = reg ? STATUS_INFO[reg.status] || STATUS_INFO.pending : null;
  const Icon = info?.icon;
  const refundedText = reg?.status === 'refunded'
    ? `Your registration was refunded${reg.refunded_at ? ` on ${formatShortDate(reg.refunded_at)}` : ''}. You are no longer in this category.`
    : null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f3f6f8] px-4 py-8">
      <div className="w-full max-w-md">
        <div className="rounded-3xl border border-ink-100 bg-white p-7 text-center shadow-sm">
          {reg ? (
            <>
              <span className={`mx-auto flex h-12 w-12 items-center justify-center rounded-2xl ${info.tone}`}>
                <Icon size={24} />
              </span>
              <p className="mt-4 text-xs font-bold uppercase tracking-wide text-ink-400">{reg.event_name}</p>
              <h1 className="mt-1 font-display text-xl font-bold text-ink-900">
                {reg.player_name}
                {reg.player2_name ? ` & ${reg.player2_name}` : ''}
              </h1>
              {reg.category_name && (
                <p className="mt-0.5 text-sm text-ink-600">
                  {reg.category_name}
                  {reg.player_level && !reg.player2_name ? ` · Level: ${reg.player_level}` : ''}
                </p>
              )}
              {reg.partner_name && (
                <p className="mx-auto mt-3 w-fit rounded-full bg-brand-50 px-3 py-1 text-sm font-semibold text-brand-700 ring-1 ring-brand-200">
                  Your partner: {reg.partner_name}
                </p>
              )}
              <div className="mt-3 flex items-center justify-center gap-1.5 text-xs font-bold text-ink-500">
                Status: <RegistrationStatusBadge status={reg.status} />
              </div>
              <p className="mt-3 text-sm text-ink-600">{refundedText || info.text}</p>
              <p className="mt-3 text-[11px] text-ink-400">Registered {formatShortDate(reg.created_at)}</p>
            </>
          ) : (
            <>
              <h1 className="font-display text-lg font-bold text-ink-900">Registration not found</h1>
              <p className="mt-2 text-sm text-ink-500">This link may be incomplete, or the registration was removed. Contact the organizer if you need help.</p>
            </>
          )}
          <Link to={linkBase} className="mt-5 inline-block text-sm font-semibold text-brand-600">
            ← Back to event page
          </Link>
        </div>

        {reg?.is_team && (
          <TeamPlayersCard
            registrationId={registrationId}
            roster={reg.roster || []}
            max={reg.roster_max || 6}
            locked={Boolean(reg.roster_locked)}
            onSaved={(roster) => setLoaded((prev) => ({ ...prev, reg: { ...prev.reg, roster } }))}
          />
        )}

        {others.length > 0 && (
          <div className="mt-4 rounded-2xl border border-ink-100 bg-white p-4 shadow-sm">
            <p className="text-xs font-bold uppercase tracking-wide text-ink-400">Your other registrations on this device</p>
            <div className="mt-2 flex flex-col gap-1.5">
              {others.map((r) => (
                <Link key={r.id} to={statusPath(linkBase, r.id)} className="rounded-xl px-3 py-2 text-sm font-semibold text-ink-700 ring-1 ring-ink-100 transition hover:bg-ink-50">
                  {r.names}
                  {r.categoryName ? <span className="font-normal text-ink-500"> · {r.categoryName}</span> : null}
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Team Event: the team's players, and an Edit that saves through
// update_team_roster. Locked (read-only) once the team has started playing.
function TeamPlayersCard({ registrationId, roster, max, locked, onSaved }) {
  const { pushToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState([]);
  const [saving, setSaving] = useState(false);
  const players = normalizeRoster(roster);
  const shortfall = rosterShortfall(players);
  const hasShirts = players.some((p) => p.shirt);

  const startEdit = () => {
    const filled = players.map((p) => ({ ...p }));
    const base = starterRoster();
    // Keep at least the 4 starter rows, filled with what's saved.
    setRows(filled.length >= TEAM_MIN ? filled : [...filled, ...base.slice(filled.length)]);
    setEditing(true);
  };

  const blocker = editing ? rosterProblems(rows, max).find((p) => /twice|at most|man or a woman/.test(p)) : '';

  const save = async () => {
    if (blocker || saving) return;
    setSaving(true);
    try {
      const saved = await updateTeamRoster(registrationId, normalizeRoster(rows));
      onSaved(saved);
      setEditing(false);
      pushToast('Players saved', 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 rounded-3xl border border-ink-100 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink-900">Your team’s players</h2>
        {!editing && !locked && (
          <button
            type="button"
            onClick={startEdit}
            className="flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold text-brand-700 ring-1 ring-brand-200 transition hover:bg-brand-50 active:scale-[0.97]"
          >
            <Pencil size={13} /> {players.length ? 'Edit players' : 'Add players'}
          </button>
        )}
      </div>

      {editing ? (
        <div className="flex flex-col gap-3">
          <TeamRosterEditor value={rows} onChange={setRows} max={max} shirtSizes={hasShirts ? ALL_SHIRT_SIZES : null} idPrefix="status-roster" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="min-h-10 rounded-full px-4 text-sm font-semibold text-ink-600 transition hover:bg-ink-100">
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={Boolean(blocker) || saving}
              className="min-h-10 rounded-full bg-brand-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 active:scale-[0.97] disabled:opacity-60"
            >
              {saving ? 'Saving…' : 'Save players'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {players.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {players.map((p, i) => (
                <li key={`${p.name}-${i}`} className="flex items-center justify-between gap-2 rounded-xl bg-ink-50/60 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate font-semibold text-ink-800">{p.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {p.shirt && <span className="text-[11px] text-ink-400">Shirt {p.shirt}</span>}
                    <GenderTag gender={p.gender} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-500">No players added yet.</p>
          )}
          {shortfall && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 ring-1 ring-amber-200">
              {shortfall}. A team plays with at least 2 men and 2 women.
            </p>
          )}
          {locked && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-500">
              <Lock size={12} /> Your team has started playing. Ask the organizer to change players.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function GenderTag({ gender }) {
  if (!gender) return null;
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${gender === 'F' ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' : 'bg-sky-50 text-sky-700 ring-1 ring-sky-200'}`}
      title={gender === 'F' ? 'Woman' : 'Man'}
    >
      {genderShort(gender)}
    </span>
  );
}

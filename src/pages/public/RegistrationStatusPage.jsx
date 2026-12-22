import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Clock, ListOrdered, RotateCcw, XCircle } from 'lucide-react';
import { getRegistrationStatus } from '../../data/eventsApi';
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
                  {reg.player_level ? ` · Level: ${reg.player_level}` : ''}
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

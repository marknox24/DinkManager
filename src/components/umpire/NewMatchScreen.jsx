import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Hand, Loader2, Play } from 'lucide-react';
import { umpireAckMatch } from '../../data/umpirePhoneApi';
import { umpireRulesFor, umpireRulesLabel } from '../../utils/umpirePhone';
import { matchLevelLabel } from '../../data/playoffApi';
import { teamWithLineup } from '../../utils/teamRoster';
import { slotLabel } from '../../utils/teamTies';

const btn = 'transition-transform duration-150 ease-out active:scale-[0.97]';
const teamName = (t) => (t ? [t.player1_name, t.player2_name].filter(Boolean).join(' / ') : 'TBD');
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// A match just arrived on the phone: where and who, before the scorer.
// Two separate answers, both recorded for the organizer:
//   Acknowledge            — "got it, on my way" (stops the reminders)
//   Open digital scoring   — goes to the existing scorer; never starts or
//                            changes the match by itself
// The match being on screen with the screen on also counts as seen, so the
// reminders stop even if the umpire walks to the court without tapping.
export default function NewMatchScreen({ match, session, onOpen }) {
  const [ackAt, setAckAt] = useState(match.alert?.acknowledged_at ?? null);
  const [ackVia, setAckVia] = useState(match.alert?.ack_via ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const sentScreenAck = useRef(false);
  const rules = umpireRulesFor(match.umpire_settings, match.bracket_kind);

  const record = async (via) => {
    const res = await umpireAckMatch(session, match.id, via);
    const alert = res?.alert;
    setAckAt(alert?.acknowledged_at ?? new Date().toISOString());
    if (alert?.ack_via) setAckVia(alert.ack_via);
    return res;
  };

  // On screen = seen (only while the screen is actually on and in front).
  useEffect(() => {
    if (ackAt) return undefined;
    const tryScreenAck = () => {
      if (document.visibilityState !== 'visible' || sentScreenAck.current) return;
      sentScreenAck.current = true;
      record('screen').catch(() => {
        sentScreenAck.current = false; // no signal: try again when it's back
      });
    };
    tryScreenAck();
    document.addEventListener('visibilitychange', tryScreenAck);
    window.addEventListener('online', tryScreenAck);
    return () => {
      document.removeEventListener('visibilitychange', tryScreenAck);
      window.removeEventListener('online', tryScreenAck);
    };
    // record is stable enough for this: it only uses session + match id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ackAt, match.id, session]);

  const acknowledge = async () => {
    setBusy(true);
    setError(null);
    try {
      await record('button');
    } catch {
      setError('No signal — the organizer will see it once this phone is back online.');
    } finally {
      setBusy(false);
    }
  };

  const open = () => {
    // Recorded in the background: opening must never wait on the network.
    umpireAckMatch(session, match.id, 'opened').catch(() => {});
    onOpen();
  };

  const acknowledged = ackVia === 'button' || ackVia === 'notification';

  return (
    <div className="rounded-3xl border border-[#e4f14a]/40 bg-[#e4f14a]/[0.08] p-5 text-left" role="alert">
      <p className="flex items-center gap-2 text-[12px] font-black uppercase tracking-[0.18em] text-[#e4f14a]">
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#e4f14a] opacity-70" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#e4f14a]" />
        </span>
        New match found!
      </p>
      <p className="mt-3 text-5xl font-black leading-none">{match.court ? `Court ${match.court}` : 'No court yet'}</p>
      <p className="mt-2 text-sm font-bold text-white/85">
        {match.match_code ? `Match #${match.match_code}` : matchLevelLabel(match)}
        {match.tie_slot ? ` · ${slotLabel(match.tie_slot)} doubles` : ''}
        {match.category_name ? ` · ${match.category_name}` : ''}
      </p>
      <div className="mt-4 rounded-2xl bg-white/[0.06] p-3">
        <p className="text-[15px] font-extrabold leading-snug">{match.tie_slot ? teamWithLineup(match.team_a?.player1_name, match.lineup_a) : teamName(match.team_a)}</p>
        <p className="my-1 text-[11px] font-bold uppercase tracking-widest text-white/40">vs</p>
        <p className="text-[15px] font-extrabold leading-snug">{match.tie_slot ? teamWithLineup(match.team_b?.player1_name, match.lineup_b) : teamName(match.team_b)}</p>
      </div>
      <p className="mt-3 text-xs text-white/60">
        {matchLevelLabel(match)} · {umpireRulesLabel(rules)}
      </p>

      <div className="mt-5 flex flex-col gap-2.5">
        {acknowledged ? (
          <p className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-500/15 px-4 text-sm font-extrabold text-emerald-200" role="status">
            <CheckCircle2 size={17} /> Acknowledged{ackAt ? ` ${clock(ackAt)}` : ''} — head to {match.court ? `Court ${match.court}` : 'the court'}
          </p>
        ) : (
          <button
            type="button"
            onClick={acknowledge}
            disabled={busy}
            className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/[0.08] px-4 text-sm font-extrabold text-white disabled:opacity-60 ${btn}`}
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Hand size={16} />} Acknowledge match
          </button>
        )}
        <button type="button" onClick={open} className={`flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-[#e4f14a] px-4 text-base font-black text-ink-900 ${btn}`}>
          <Play size={18} /> Open digital scoring
        </button>
      </div>
      {error && <p className="mt-2 text-xs font-semibold text-amber-200">{error}</p>}
      <p className="mt-3 text-[11px] leading-snug text-white/45">
        Opening the scorer doesn&rsquo;t start anything — you set up the serve and start the game there, as usual.
      </p>
    </div>
  );
}

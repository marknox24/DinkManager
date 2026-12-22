import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BellOff, BellRing, Hand, Loader2, Smartphone, Undo2, UserRoundCog } from 'lucide-react';
import Modal from '../ui/Modal';
import { supabase } from '../../lib/supabaseClient';
import { listUmpirePhones, reassignUmpireMatch, recallUmpireMatch, resendUmpireAlert, stopUmpireAlert } from '../../data/umpirePhoneApi';
import { useUmpireDesk } from '../../hooks/useUmpireDesk';
import { useToast } from '../../context/ToastContext';
import { useConfirm } from '../../context/ConfirmContext';
import { alertStatusLine } from '../../utils/umpirePhone';
import { teamLabel } from '../../utils/match';

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ACK_VIA = { screen: 'match on their screen', button: 'tapped Acknowledge', notification: 'from the notification', opened: 'opened the scorer' };
const tones = { ok: 'bg-emerald-50 text-emerald-700', warn: 'bg-amber-50 text-amber-800', muted: 'bg-ink-50 text-ink-600' };

// A match on an umpire's phone, from its court card: is the alert getting
// through, has the umpire answered, and the organizer's options —
// resend, stop reminders, change umpire, take it back to score here.
export default function PhoneMatchModal({ match, onClose, onChanged }) {
  const { eventId } = useParams();
  const desk = useUmpireDesk();
  const { pushToast } = useToast();
  const confirm = useConfirm();
  const phone = desk.phones.find((p) => p.match_id === match.id) || null;
  const alert = phone?.alert || null;
  const devices = desk.devices.find((d) => d.umpire_id === match.umpire_id) || null;
  const deviceCount = phone?.devices ?? devices?.count ?? 0;
  const status = alertStatusLine(alert, deviceCount, { formatTime: clock });
  const [busy, setBusy] = useState(null); // which action is running
  const [picking, setPicking] = useState(false);
  const [candidates, setCandidates] = useState(null);

  // Umpires who could take this match: phone link, not on a break, not on
  // another phone match right now.
  useEffect(() => {
    if (!picking || !eventId) return undefined;
    let stop = false;
    (async () => {
      try {
        const [{ data, error }, linked] = await Promise.all([
          supabase.from('umpires').select('id, name, away_since, away_reason').eq('event_id', eventId).order('name'),
          listUmpirePhones(eventId),
        ]);
        if (error) throw error;
        const busyIds = new Set(desk.phones.filter((p) => p.match_id !== match.id).map((p) => p.umpire_id));
        const deviceIds = new Map(desk.devices.map((d) => [d.umpire_id, d.count]));
        if (!stop) {
          setCandidates(
            (data || [])
              .filter((u) => u.id !== match.umpire_id && linked.has(u.id))
              .map((u) => ({
                ...u,
                why: u.away_since ? `On a break (${String(u.away_reason || '').toUpperCase()})` : busyIds.has(u.id) ? 'Scoring another court' : null,
                devices: deviceIds.get(u.id) || 0,
              }))
          );
        }
      } catch (e) {
        if (!stop) {
          setCandidates([]);
          pushToast(e.message || "Couldn't load umpires", 'error');
        }
      }
    })();
    return () => {
      stop = true;
    };
  }, [picking, eventId, match.id, match.umpire_id, desk.phones, desk.devices, pushToast]);

  const run = async (key, action, success) => {
    setBusy(key);
    try {
      const res = await action();
      if (res && res.ok === false) {
        pushToast(res.error || 'That didn’t work.', 'error');
        return false;
      }
      pushToast(typeof success === 'function' ? success(res) : success, 'success');
      desk.refresh();
      await onChanged?.();
      return true;
    } catch (e) {
      pushToast(e.message || 'That didn’t work.', 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const resend = () =>
    run('resend', () => resendUmpireAlert(match.id), (res) => (res?.devices ? `Alert sent again to ${match.umpire_name}` : `${match.umpire_name} has no phone with alerts on — it shows on their screen only`));
  const stopReminders = () => run('stop', () => stopUmpireAlert(match.id), 'Reminders stopped');
  const reassign = async (u) => {
    if (match.live_score) {
      const ok = await confirm({
        title: `Give this match to ${u.name}?`,
        confirmLabel: 'Change umpire',
        message: `${match.umpire_name} has already started scoring. ${u.name} starts the game again from 0–0 on their phone.`,
      });
      if (!ok) return;
    }
    const done = await run('reassign', () => reassignUmpireMatch(match.id, u.id), `Sent to ${u.name}'s phone`);
    if (done) onClose();
  };
  const recall = async () => {
    const ok = await confirm({
      title: 'Take this match back from the phone?',
      confirmLabel: 'Take back',
      message: `${match.umpire_name}'s phone stops scoring it and the reminders end. The match stays live here — use Score live or Finish.`,
    });
    if (!ok) return;
    const done = await run('recall', () => recallUmpireMatch(match.id), 'Match taken back — score it here');
    if (done) onClose();
  };

  const actionBtn =
    'press-scale flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-bold text-ink-800 ring-1 ring-ink-200 transition hover:bg-ink-50 disabled:opacity-50';

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={`${match.court ? `Court ${match.court}` : 'Match'} · ${match.umpire_name || 'Umpire'}'s phone`} icon={Smartphone}>
      <p className="mb-3 text-sm text-ink-500">
        {teamLabel(match.team_a)} <span className="text-ink-400">vs</span> {teamLabel(match.team_b)}
      </p>

      <div className={`rounded-xl px-3 py-2.5 text-sm font-bold ${tones[status.tone]}`} role="status">
        {status.text}
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-ink-600">
        <dt className="text-ink-400">Alerts sent</dt>
        <dd>
          {alert ? `${alert.delivered_count || 0} delivered${alert.last_sent_at ? ` · last try ${clock(alert.last_sent_at)}` : ''}` : '—'}
          {alert?.reminding ? ' · reminding' : ''}
        </dd>
        <dt className="text-ink-400">Answered</dt>
        <dd>
          {alert?.acknowledged_at ? `${clock(alert.acknowledged_at)} — ${ACK_VIA[alert.ack_via] || 'yes'}` : 'Not yet'}
          {alert?.opened_at ? ` · scorer opened ${clock(alert.opened_at)}` : ''}
        </dd>
        <dt className="text-ink-400">Alert devices</dt>
        <dd>
          {deviceCount > 0 ? `${deviceCount}${devices?.labels?.length ? ` — ${devices.labels.join(', ')}` : ''}` : 'None — alerts are off on their phone'}
          {devices?.last_ok_at ? ` · last reached ${clock(devices.last_ok_at)}` : ''}
        </dd>
      </dl>

      {picking ? (
        <div className="mt-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">Give this match to</p>
          {candidates === null ? (
            <p className="flex items-center gap-2 py-3 text-sm text-ink-400">
              <Loader2 size={14} className="animate-spin" /> Loading umpires…
            </p>
          ) : candidates.length === 0 ? (
            <p className="py-3 text-sm text-ink-500">No other umpire has a phone link. Set one up on the Umpires page.</p>
          ) : (
            <div className="flex max-h-[40vh] flex-col gap-1.5 overflow-y-auto">
              {candidates.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  disabled={Boolean(u.why) || Boolean(busy)}
                  onClick={() => reassign(u)}
                  className="press-scale flex items-center gap-3 rounded-xl bg-ink-50 px-3 py-2.5 text-left transition hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-ink-800">{u.name}</span>
                    <span className="block text-[11px] text-ink-500">{u.why || (u.devices ? 'Alerts on' : 'No alerts — shows on their screen only')}</span>
                  </span>
                  {busy === 'reassign' && <Loader2 size={14} className="animate-spin text-ink-400" />}
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setPicking(false)} className="mt-3 text-xs font-bold text-ink-500 underline">
            Back
          </button>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-2">
          <button type="button" onClick={resend} disabled={Boolean(busy)} className={actionBtn}>
            {busy === 'resend' ? <Loader2 size={16} className="animate-spin" /> : <BellRing size={16} className="text-brand-600" />}
            <span className="flex-1">
              Resend alert
              <span className="block text-[11px] font-medium text-ink-500">Buzz their phone 5 times now{alert?.acknowledged_at ? '' : ', and remind them until they answer'}</span>
            </span>
          </button>
          {alert?.reminding && (
            <button type="button" onClick={stopReminders} disabled={Boolean(busy)} className={actionBtn}>
              {busy === 'stop' ? <Loader2 size={16} className="animate-spin" /> : <BellOff size={16} className="text-ink-500" />}
              <span className="flex-1">
                Stop reminders
                <span className="block text-[11px] font-medium text-ink-500">They already know (you told them in person)</span>
              </span>
            </button>
          )}
          <button type="button" onClick={() => setPicking(true)} disabled={Boolean(busy)} className={actionBtn}>
            <UserRoundCog size={16} className="text-brand-600" />
            <span className="flex-1">
              Change umpire
              <span className="block text-[11px] font-medium text-ink-500">Send this match to another umpire&rsquo;s phone</span>
            </span>
          </button>
          <button type="button" onClick={recall} disabled={Boolean(busy)} className={`${actionBtn} text-rose-700 ring-rose-200 hover:bg-rose-50`}>
            {busy === 'recall' ? <Loader2 size={16} className="animate-spin" /> : <Undo2 size={16} />}
            <span className="flex-1">
              Take back from phone
              <span className="block text-[11px] font-medium text-rose-600/80">Cancel the phone assignment and score it here</span>
            </span>
          </button>
          {!alert?.acknowledged_at && deviceCount === 0 && (
            <p className="mt-1 flex items-start gap-1.5 text-[11px] text-ink-500">
              <Hand size={12} className="mt-0.5 shrink-0" /> Without alerts on their phone, {match.umpire_name || 'the umpire'} only sees the match while the umpire page is open.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}

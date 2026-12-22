import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { CheckCircle2, CloudOff, Loader2, LogOut, PenLine, RefreshCw, Sun, Trophy, Wifi } from 'lucide-react';
import Logo from '../../components/ui/Logo';
import ScorerSetup from '../../components/scoring/ScorerSetup';
import LiveScorer from '../../components/scoring/LiveScorer';
import { setupFromMatch } from '../../components/scoring/setupFromMatch';
import { useLiveScore, matchScoreKey, hasLiveScore, useWakeLock } from '../../components/scoring/useLiveScore';
import { announceNow } from '../../components/scoring/useAnnouncer';
import { setVoiceAuth } from '../../components/scoring/humanVoice';
import SignaturePad from '../../components/umpire/SignaturePad';
import MatchAlerts, { TestAlertButton, forgetPushAlerts, usePushAlerts } from '../../components/umpire/MatchAlerts';
import NewMatchScreen from '../../components/umpire/NewMatchScreen';
import { AwayScreen, TakeBreak } from '../../components/umpire/AwayPanel';
import { HelpSheet, HelpStatus, HelpTool, MedicalOverlay } from '../../components/umpire/HelpPanel';
import { useLivePush } from '../../components/umpire/useLivePush';
import { useHelpQueue } from '../../components/umpire/useHelpQueue';
import { umpireAckMatch, umpireCurrentMatch, umpireMatchStatus, umpireSignIn, umpireSubmitResult } from '../../data/umpirePhoneApi';
import {
  ALERTS_LABELS,
  addOpened,
  infoKey,
  isOfflineError,
  liveScoreLabel,
  matchGoneNotice,
  medicalMinutesFor,
  mergeHelpRequests,
  openedId,
  openedKey,
  pendingKey,
  resultHeadline,
  sessionKey,
  showNewMatchScreen,
  submitOutcome,
  umpireRulesFor,
  umpireRulesLabel,
  winnerSigners,
} from '../../utils/umpirePhone';
import { matchLevelLabel } from '../../data/playoffApi';
import useSeo from '../../hooks/useSeo';

const WAIT_POLL_MS = 5000; // waiting for a match
const SCORING_POLL_MS = 15000; // scoring: only to notice the organizer closing it
const AWAY_POLL_MS = 15000; // on a break: only to notice the organizer ending it
const RETRY_MS = 5000;

const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};
const writeJson = (key, value) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked */
  }
};

const btn = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// "Keep screen on while scoring" — on unless the umpire turned it off on this
// phone. Only ever held while a match is open in the scorer.
const KEEP_AWAKE_KEY = 'dm:umpire-keep-awake';
const wakeLockSupported = () => typeof navigator !== 'undefined' && 'wakeLock' in navigator;
function useKeepAwakePref() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(KEEP_AWAKE_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const set = useCallback((value) => {
    try {
      localStorage.setItem(KEEP_AWAKE_KEY, value ? '1' : '0');
    } catch {
      /* storage blocked */
    }
    setOn(value);
  }, []);
  return [on, set];
}

function KeepAwakeSwitch({ on, onChange, dark = true }) {
  const supported = wakeLockSupported();
  return (
    <label className={`flex items-center gap-3 rounded-xl px-3 py-2.5 ${dark ? 'bg-white/[0.06]' : 'bg-ink-100'}`}>
      <Sun size={16} className={dark ? 'shrink-0 text-[#e4f14a]' : 'shrink-0 text-ink-600'} />
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-bold ${dark ? 'text-white' : 'text-ink-900'}`}>Keep screen on while scoring</span>
        <span className={`block text-[11px] ${dark ? 'text-white/50' : 'text-ink-500'}`}>
          {supported ? 'Only while a match is open — it can sleep again between matches.' : 'This phone can’t keep the screen on from a web page. Set a longer auto-lock in its settings.'}
        </span>
      </span>
      <input
        type="checkbox"
        checked={on && supported}
        disabled={!supported}
        onChange={(e) => onChange(e.target.checked)}
        className="h-5 w-5 shrink-0 accent-[#e4f14a]"
        aria-label="Keep screen on while scoring"
      />
    </label>
  );
}

function Shell({ children, header = true, umpireName, onSignOut, offline = false }) {
  return (
    <div className="min-h-dvh bg-[#0b1120] px-5 pb-10 text-white" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
      {header && (
        <header className="mx-auto mb-6 flex w-full max-w-md items-center gap-2">
          <Logo size={24} />
          <span className="ml-1 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white/80">Umpire</span>
          {umpireName && onSignOut && (
            <button type="button" onClick={onSignOut} className="ml-auto flex items-center gap-1 text-xs font-semibold text-white/50">
              <LogOut size={13} /> Sign out
            </button>
          )}
        </header>
      )}
      {offline && (
        <div className="mx-auto mb-4 flex w-full max-w-md items-center gap-2 rounded-2xl bg-amber-500/20 px-4 py-2.5 text-xs font-semibold text-amber-100" role="status">
          <CloudOff size={15} className="shrink-0" /> No signal right now — everything is kept on this phone and sent when it&rsquo;s back.
        </div>
      )}
      <div className="mx-auto w-full max-w-md">{children}</div>
    </div>
  );
}

function PinScreen({ token, onSignedIn }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (value) => {
    setBusy(true);
    setError(null);
    try {
      const res = await umpireSignIn(token, value);
      if (res?.ok) onSignedIn(res);
      else {
        setError(res?.error || 'Could not sign in.');
        setPin('');
      }
    } catch {
      setError('No connection. Check the wifi and try again.');
    } finally {
      setBusy(false);
    }
  };

  const press = (d) => {
    if (busy) return;
    const next = (pin + d).slice(0, 4);
    setPin(next);
    if (next.length === 4) submit(next);
  };

  return (
    <Shell>
      <h1 className="text-2xl font-extrabold">Enter your umpire PIN</h1>
      <p className="mt-1 text-sm text-white/60">The 4-digit PIN from the organizer. You only need it once on this phone.</p>
      <div className="mb-3 mt-6 flex justify-center gap-3" aria-label={`${pin.length} of 4 digits entered`}>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`h-4 w-4 rounded-full ${i < pin.length ? 'bg-[#e4f14a]' : 'bg-white/15'}`} />
        ))}
      </div>
      {/* The message slot is always there, so a wrong PIN doesn't push the
          keypad down under a thumb that's about to tap the next digit. */}
      <p
        role="alert"
        className={`mb-4 flex min-h-10 items-center justify-center rounded-xl px-3 py-1 text-center text-sm font-semibold ${error ? 'bg-rose-500/15 text-rose-200' : ''}`}
      >
        {error}
      </p>
      <div className="grid grid-cols-3 gap-3">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((d) =>
          d === '' ? (
            <span key="blank" />
          ) : (
            <button
              key={d}
              type="button"
              disabled={busy}
              onClick={() => (d === '⌫' ? setPin((p) => p.slice(0, -1)) : press(d))}
              className={`h-16 rounded-2xl bg-white/[0.08] text-2xl font-bold disabled:opacity-50 ${btn}`}
              aria-label={d === '⌫' ? 'Delete' : d}
            >
              {busy && pin.length === 4 && d === '0' ? <Loader2 className="mx-auto animate-spin" size={22} /> : d}
            </button>
          )
        )}
      </div>
    </Shell>
  );
}

// Sits under the voice button: green = the organizer has the latest score.
function SyncChip({ status }) {
  const map = {
    synced: { icon: <Wifi size={15} />, text: 'Score synced', cls: 'bg-emerald-500/20 text-emerald-200' },
    sending: { icon: <Loader2 size={15} className="animate-spin" />, text: 'Sending score', cls: 'bg-white/10 text-white/70' },
    offline: { icon: <CloudOff size={15} />, text: 'Offline — the score will be sent when the wifi is back', cls: 'bg-amber-500/30 text-amber-200' },
  };
  const s = map[status] || map.sending;
  return (
    <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${s.cls}`} role="status" aria-label={s.text} title={s.text}>
      {s.icon}
    </span>
  );
}

// The winning team signs, then the result goes to the organizer.
function SignScreen({ setup, state, onBack, onSubmit, submitting, error }) {
  const names = winnerSigners(setup, state.winner);
  const [signer, setSigner] = useState(names.length === 1 ? names[0] : null);
  const score = `${Math.max(state.score.A, state.score.B)}–${Math.min(state.score.A, state.score.B)}`;
  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-[#f3f6f8] px-4 pb-8 text-ink-900" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
      <div className="mx-auto w-full max-w-lg landscape:grid landscape:max-w-3xl landscape:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] landscape:gap-x-6">
        <div>
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-brand-600">
          <Trophy size={14} /> Winner signs
        </p>
        <h2 className="mt-1 text-xl font-extrabold">
          {setup.teams[state.winner].name} won {score}
        </h2>
        <p className="mt-1 text-sm text-ink-500">Hand the phone to the winner. Signing confirms the score; it is then sent to the organizer.</p>
        <button type="button" onClick={onBack} disabled={submitting} className="mt-4 hidden text-sm font-semibold text-ink-500 underline landscape:block">
          Back to the scorer (fix the score)
        </button>
        </div>
        <div>

        {!signer ? (
          <div className="mt-5 landscape:mt-0">
            <p className="mb-2 text-sm font-bold text-ink-700">Who is signing?</p>
            <div className="flex flex-col gap-2">
              {(names.length ? names : [setup.teams[state.winner].name]).map((n) => (
                <button key={n} type="button" onClick={() => setSigner(n)} className={`min-h-14 rounded-xl border border-ink-200 bg-white px-4 text-left text-base font-bold ${btn}`}>
                  {n}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mt-5 landscape:mt-0">
            <SignaturePad
              signerName={signer}
              onConfirm={(png) => onSubmit({ signerName: signer, signaturePng: png })}
              onCancel={names.length > 1 ? () => setSigner(null) : undefined}
            />
          </div>
        )}
        {submitting && (
          <p className="mt-4 flex items-center justify-center gap-2 text-sm font-semibold text-ink-600">
            <Loader2 size={16} className="animate-spin" /> Sending result…
          </p>
        )}
        {error && <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{error}</p>}
        <button type="button" onClick={onBack} disabled={submitting} className="mt-6 w-full text-center text-sm font-semibold text-ink-500 underline landscape:hidden">
          Back to the scorer (fix the score)
        </button>
        </div>
      </div>
    </div>
  );
}

// One match on this phone, from setup to the signed result. Keyed by match
// id by the parent, so its rally log (localStorage) is the right one.
function MatchScoring({ match, session, help, onClosed, onSignedOut, onQueued, requests = [], skewMs = 0, onRequestsChanged, keepAwake = true, onKeepAwake }) {
  const [helpOpen, setHelpOpen] = useState(false);
  const openRequest = requests.some((r) => !r.resolved_at);
  const medical = requests.find((r) => r.kind === 'medical' && !r.resolved_at);
  const { game, state, stats, start, point, fault, timeout, switchEnds, sideOut, setServer, stack, undo, reset } = useLiveScore(matchScoreKey(match.id));
  const [signing, setSigning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const rules = umpireRulesFor(match.umpire_settings, match.bracket_kind);
  const syncStatus = useLivePush({ session, matchId: match.id, state, target: game?.setup?.target || rules.target, onClosed, onSignedOut, paused: submitting });
  // Held while this match is open (setup, rallies, signature) and let go as
  // soon as the result is sent or the match closes (this screen goes away).
  useWakeLock(keepAwake);
  const medicalMinutes = medicalMinutesFor(match.umpire_settings);
  const title = `${match.category_name ? `${match.category_name}: ` : ''}${matchLevelLabel(match)}${match.court ? ` · Court ${match.court}` : ''}`;

  const submit = async ({ signerName, signaturePng }) => {
    const payload = {
      matchId: match.id,
      operationId: crypto.randomUUID(),
      clientTs: new Date().toISOString(),
      scoreA: state.score.A,
      scoreB: state.score.B,
      signerName,
      signaturePng,
      setup: game.setup,
      rallies: game.rallies,
    };
    setSubmitting(true);
    setError(null);
    try {
      const res = await umpireSubmitResult(session, payload);
      const outcome = submitOutcome(res);
      if (outcome === 'done') {
        reset();
        onQueued({ done: true, payload, teams: game.setup.teams });
      } else if (outcome === 'closed') {
        reset();
        onClosed(res.error);
      } else if (outcome === 'signout') onSignedOut();
      else setError(res?.error || 'Could not send the result.');
    } catch {
      // No connection: keep it and keep trying in the background.
      reset();
      onQueued({ done: false, payload, teams: game.setup.teams });
    } finally {
      setSubmitting(false);
    }
  };

  if (!game) {
    return (
      <Shell>
        <p className="mb-1 text-xs font-bold uppercase tracking-wide text-[#e4f14a]">{title}</p>
        <h2 className="mb-4 text-lg font-extrabold">Set up and start scoring</h2>
        <div className="rounded-2xl bg-[#f3f6f8] p-3 text-ink-900">
          <ScorerSetup
            initial={setupFromMatch(match, rules)}
            lockTeams
            lockedRules={rules.fromOrganizer ? umpireRulesLabel(rules) : null}
            onStart={start}
            startLabel="Start scoring"
          />
        </div>
        {onKeepAwake && (
          <div className="mt-4">
            <KeepAwakeSwitch on={keepAwake} onChange={onKeepAwake} />
          </div>
        )}
        <button
          type="button"
          onClick={() => setHelpOpen(true)}
          className={`mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold ${openRequest ? 'bg-rose-500 text-white' : 'bg-rose-500/15 text-rose-200'} ${btn}`}
        >
          {openRequest ? 'Help called — see status' : 'Need help? Call the head umpire'}
        </button>
        {helpOpen && (
          <HelpSheet help={help} teams={setupFromMatch(match, rules).teams} medicalMinutes={medicalMinutes} requests={requests} onChanged={onRequestsChanged} onClose={() => setHelpOpen(false)} />
        )}
        {medical && <MedicalOverlay help={help} request={medical} skewMs={skewMs} onEnded={() => onRequestsChanged(null)} />}
      </Shell>
    );
  }

  return (
    <>
      <LiveScorer
        keepAwake={keepAwake}
        statusSlot={<SyncChip status={syncStatus} />}
        extraTool={<HelpTool active={openRequest} onClick={() => setHelpOpen(true)} />}
        title={title}
        setup={game.setup}
        state={state}
        stats={stats}
        actions={{ point, fault, timeout, switchEnds, sideOut, setServer, stack }}
        onUndo={undo}
        gameOverActions={
          <button type="button" onClick={() => setSigning(true)} className={`flex items-center justify-center gap-2 rounded-xl bg-ink-900 px-4 py-3 text-[15px] font-bold text-white ${btn}`}>
            <PenLine size={16} /> Winner signs · {Math.max(state.score.A, state.score.B)}–{Math.min(state.score.A, state.score.B)}
          </button>
        }
      />
      {signing && state.gameOver && (
        <SignScreen setup={game.setup} state={state} onBack={() => setSigning(false)} onSubmit={submit} submitting={submitting} error={error} />
      )}
      {medical && <MedicalOverlay help={help} request={medical} skewMs={skewMs} onEnded={() => onRequestsChanged(null)} />}
      {helpOpen && (
        <HelpSheet help={help} teams={game.setup.teams} medicalMinutes={medicalMinutes} requests={requests} onChanged={onRequestsChanged} onClose={() => setHelpOpen(false)} />
      )}
    </>
  );
}

// /u/:token — an umpire's phone. No account: the QR link + PIN sign it in,
// then it waits for the organizer to send a match, scores it, collects the
// winner's signature and submits the result.
// Auto-assign lined this umpire up for a court while the game there is
// nearly over: walk over now, the match opens by itself when it ends.
function UpNextCard({ onDeck }) {
  const score = liveScoreLabel(onDeck.from_score, { doubles: false });
  return (
    <div className="rounded-2xl border border-[#e4f14a]/40 bg-[#e4f14a]/10 p-4 text-left" role="status">
      <p className="text-[11px] font-extrabold uppercase tracking-widest text-[#e4f14a]">You&rsquo;re up next</p>
      <p className="mt-1 text-3xl font-black leading-none">{onDeck.court ? `Court ${onDeck.court}` : 'Next match'}</p>
      <p className="mt-2 text-sm font-bold">
        {onDeck.team_a_name} vs {onDeck.team_b_name}
      </p>
      <p className="text-xs text-white/60">
        {onDeck.category_name}
        {onDeck.match_code ? ` · ${onDeck.match_code}` : ''}
      </p>
      <p className="mt-3 text-sm text-white/80">
        {score ? <>The game there is at <span className="font-black tabular-nums text-white">{score}</span>. </> : null}
        Head over now — the match opens here when it ends.
      </p>
      <p className="mt-2 text-[11px] text-white/45">Need a break instead? Taking one hands this court to another umpire.</p>
    </div>
  );
}

// Waiting screen: is this phone ready to get its next match?
function DeviceStatus({ eventName, umpireName, offline, loaded, lastSyncAt, alertsState, devices, onDeck }) {
  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const alertsOn = alertsState === 'on';
  const rows = [
    ['Tournament', eventName || '—'],
    ['Umpire', umpireName || '—'],
    ['Connection', offline ? 'No signal' : loaded ? 'Connected' : 'Connecting…', offline ? 'warn' : loaded ? 'ok' : null],
    ['Last sync', lastSyncAt ? time(lastSyncAt) : '—'],
    ['Notifications', alertsState ? ALERTS_LABELS[alertsState] || alertsState : 'Checking…', alertsOn ? 'ok' : alertsState ? 'warn' : null],
    ['This device', alertsOn ? `Gets alerts${devices > 1 ? ` · ${devices} devices` : ''}` : 'Keep this page open'],
    ['Upcoming', onDeck ? `${onDeck.court ? `Court ${onDeck.court}` : 'Next match'} — you're up next` : 'Nothing yet'],
  ];
  const dot = { ok: 'bg-emerald-400', warn: 'bg-amber-400' };
  return (
    <dl className="mt-5 divide-y divide-white/[0.06] rounded-2xl bg-white/[0.04] px-3 text-left text-xs">
      {rows.map(([label, value, tone]) => (
        <div key={label} className="flex items-center justify-between gap-3 py-2">
          <dt className="shrink-0 text-white/50">{label}</dt>
          <dd className="flex min-w-0 items-center gap-1.5 text-right font-semibold text-white/90">
            {tone && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot[tone]}`} />}
            <span className="truncate">{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function UmpirePhonePage() {
  const { token } = useParams();
  useSeo({ path: '/u', noindex: true, title: 'Umpire | DinkManager', description: 'Score matches sent by the organizer.' });
  const [session, setSession] = useState(() => readJson(sessionKey(token)));
  // { umpire_name, event_name, match, ... } — starts from the copy saved on
  // this phone, so a reload with no signal goes straight back to the match.
  const [info, setInfo] = useState(() => (readJson(sessionKey(token)) ? readJson(infoKey(token)) : null));
  const [loaded, setLoaded] = useState(() => Boolean(info));
  const [offline, setOffline] = useState(false);
  const [notice, setNotice] = useState(null);
  const [pending, setPending] = useState(() => readJson(pendingKey(token))); // { payload, teams }
  const [sent, setSent] = useState(null); // last result that reached the organizer
  const announcedId = useRef(null);
  const matchId = info?.match?.id ?? null;
  const away = info?.away ?? null;
  const isAway = Boolean(away);
  // Server clock − this phone's clock, so the break timer matches the organizer's.
  const [skewMs, setSkewMs] = useState(0);
  const pollRef = useRef(null);
  const help = useHelpQueue({ token, session: session?.session, skewMs, onSent: () => pollRef.current?.() });
  const requests = mergeHelpRequests(info?.requests ?? [], help.queue);
  const hasOpenRequest = requests.some((r) => !r.resolved_at);
  const [helpOpen, setHelpOpen] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [keepAwake, setKeepAwake] = useKeepAwakePref();
  const alerts = usePushAlerts(session?.session || null);
  // Matches opened in the scorer on this phone: a reload goes straight back
  // to the scorer instead of the "New match" screen.
  const [openedList, setOpenedList] = useState(() => readJson(openedKey(token)) || []);
  const openedIds = useMemo(() => new Set(openedList), [openedList]);
  const markOpened = useCallback(
    (id) => {
      setOpenedList((list) => {
        const next = addOpened(list, id);
        writeJson(openedKey(token), next);
        return next;
      });
    },
    [token]
  );
  // A notification opens /u/<token>?m=<match>: if that match isn't this
  // phone's any more, say why instead of opening anything.
  const [searchParams, setSearchParams] = useSearchParams();
  const notifiedMatchId = searchParams.get('m');
  const knownMatchIds = useRef(new Set());

  // The phone has no login, so its session key is what lets it ask the
  // server for new human-voice calls.
  const sessionKeyValue = session?.session || null;
  useEffect(() => {
    setVoiceAuth(sessionKeyValue ? () => `umpire:${sessionKeyValue}` : null);
    return () => setVoiceAuth(null);
  }, [sessionKeyValue]);

  // Added to the Home Screen, this page must reopen as this umpire's link,
  // not the organizer dashboard the site's main manifest opens.
  useEffect(() => {
    const link = document.querySelector('link[rel="manifest"]');
    if (!link) return undefined;
    const before = link.getAttribute('href');
    link.setAttribute('href', `/api/umpire-manifest?t=${encodeURIComponent(token)}`);
    return () => link.setAttribute('href', before);
  }, [token]);

  const signOut = useCallback(() => {
    writeJson(sessionKey(token), null);
    writeJson(infoKey(token), null);
    setSession(null);
    setInfo(null);
  }, [token]);
  // The umpire tapped Sign out: this phone stops getting their alerts too.
  const userSignOut = useCallback(() => {
    forgetPushAlerts(session?.session);
    signOut();
  }, [session, signOut]);

  const poll = useCallback(async () => {
    if (!session) return;
    try {
      const res = await umpireCurrentMatch(session.session);
      if (res?.error === 'signed_out') return signOut();
      if (res?.server_now) setSkewMs(Date.parse(res.server_now) - Date.now());
      setInfo(res);
      writeJson(infoKey(token), res);
      setOffline(false);
      setLoaded(true);
      setLastSyncAt(Date.now());
    } catch (e) {
      if (isOfflineError(e)) setOffline(true);
      setLoaded(true); // offline: keep showing what we have
    }
  }, [session, signOut, token]);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  // Waiting phones look every 5 s; a scoring phone only every 15 s (its own
  // score pushes already tell it if the organizer closed the match).
  useEffect(() => {
    if (!session) return undefined;
    const first = setTimeout(poll, 0);
    const every = hasOpenRequest ? WAIT_POLL_MS : matchId ? SCORING_POLL_MS : isAway ? AWAY_POLL_MS : WAIT_POLL_MS;
    const id = setInterval(() => document.visibilityState === 'visible' && poll(), every);
    const onVisible = () => document.visibilityState === 'visible' && poll();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [session, matchId, isAway, hasOpenRequest, poll]);

  // Lined up for a court (auto-assign): buzz once, then a card until the
  // match arrives.
  const onDeck = info?.on_deck ?? null;
  const announcedDeck = useRef(null);
  useEffect(() => {
    if (!onDeck) return;
    const key = `${onDeck.id}:${onDeck.court}`;
    if (announcedDeck.current === key) return;
    announcedDeck.current = key;
    navigator.vibrate?.([200, 100, 200, 100, 200]);
    announceNow(`You're up next${onDeck.court ? ` on court ${onDeck.court}` : ''}.`);
  }, [onDeck]);

  // A new match arrives: buzz and say where.
  useEffect(() => {
    const m = info?.match;
    if (!m || announcedId.current === m.id) return;
    announcedId.current = m.id;
    navigator.vibrate?.([300, 100, 300, 100, 300]);
    announceNow(`New match${m.court ? `, court ${m.court}` : ''}.`);
  }, [info]);

  // Opened from a notification about a match: check it's still ours.
  useEffect(() => {
    if (!notifiedMatchId || !session || !loaded) return;
    const clear = () =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('m');
          return next;
        },
        { replace: true }
      );
    if (info?.match?.id === notifiedMatchId) {
      // Tapped the alert for the match already here: that answers it (stops
      // a Resend burst on a match that is already open in the scorer).
      umpireAckMatch(session.session, notifiedMatchId, 'screen').catch(() => {});
      clear();
      return;
    }
    let stop = false;
    umpireMatchStatus(session.session, notifiedMatchId)
      .then((res) => {
        if (stop) return;
        if (res?.status && res.status !== 'yours') setNotice(matchGoneNotice(res.status));
        else if (res?.status === 'yours') pollRef.current?.();
        clear();
      })
      .catch(() => {
        /* no signal: the link stays, checked again on the next load */
      });
    return () => {
      stop = true;
    };
  }, [notifiedMatchId, session, loaded, info?.match?.id, setSearchParams]);

  // A match this phone knew about was moved to another umpire or taken back.
  const lastEnded = info?.last_ended ?? null;
  const shownEnded = useRef(new Set());
  useEffect(() => {
    if (info?.match?.id) knownMatchIds.current.add(info.match.id);
    if (!lastEnded || info?.match?.id === lastEnded.match_id) return;
    const key = `${lastEnded.match_id}:${lastEnded.reason}`;
    if (shownEnded.current.has(key)) return;
    shownEnded.current.add(key);
    if (knownMatchIds.current.has(lastEnded.match_id)) {
      setNotice(matchGoneNotice(lastEnded.reason));
    }
  }, [info, lastEnded]);

  // A result that couldn't reach the server keeps retrying.
  useEffect(() => {
    if (!pending || pending.done || !session) return undefined;
    let stop = false;
    const tryOnce = async () => {
      try {
        const res = await umpireSubmitResult(session.session, pending.payload);
        const outcome = submitOutcome(res);
        if (stop) return;
        if (outcome === 'done') {
          writeJson(pendingKey(token), null);
          setPending(null);
          setSent(pending);
          poll();
        } else if (outcome === 'closed' || outcome === 'invalid') {
          writeJson(pendingKey(token), null);
          setPending(null);
          setNotice(res?.error || 'The result could not be saved. Tell the organizer the score.');
        } else if (outcome === 'signout') signOut();
      } catch {
        /* still offline */
      }
    };
    tryOnce();
    const id = setInterval(tryOnce, RETRY_MS);
    window.addEventListener('online', tryOnce);
    return () => {
      stop = true;
      clearInterval(id);
      window.removeEventListener('online', tryOnce);
    };
  }, [pending, session, token, poll, signOut]);

  // A help call / medical timeout changed: show it now, confirm with a poll.
  const onRequestsChanged = (res) => {
    if (res?.server_now) setSkewMs(Date.parse(res.server_now) - Date.now());
    if (res?.request) setInfo((i) => (i ? { ...i, requests: [res.request, ...(i.requests || []).filter((r) => r.id !== res.request.id)] } : i));
    poll();
  };

  if (!session) {
    return (
      <PinScreen
        token={token}
        onSignedIn={(res) => {
          const s = { session: res.session, umpire_name: res.umpire_name, event_name: res.event_name };
          writeJson(sessionKey(token), s);
          setSession(s);
        }}
      />
    );
  }

  const umpireName = info?.umpire_name || session.umpire_name;
  const eventName = info?.event_name || session.event_name;

  if (pending && !pending.done) {
    return (
      <Shell umpireName={umpireName}>
        <div className="rounded-2xl bg-amber-500/15 p-5 text-center">
          <CloudOff size={32} className="mx-auto text-amber-300" />
          <p className="mt-2 text-lg font-extrabold">Result saved on this phone</p>
          <p className="mt-1 text-3xl font-black tabular-nums text-[#e4f14a]">{resultHeadline(pending).score}</p>
          {resultHeadline(pending).winner && <p className="mt-0.5 text-sm font-bold text-white">{resultHeadline(pending).winner} won</p>}
          <p className="mt-2 text-sm text-white/70">No connection right now. It will be sent automatically — keep this page open.</p>
          <p className="mt-3 flex items-center justify-center gap-2 text-xs text-white/50">
            <RefreshCw size={12} className="animate-spin" /> Trying again every few seconds
          </p>
        </div>
      </Shell>
    );
  }

  if (info?.match && !sent && showNewMatchScreen(info.match, { openedIds, hasScore: hasLiveScore(info.match.id) })) {
    return (
      <Shell umpireName={umpireName} onSignOut={userSignOut} offline={offline}>
        <NewMatchScreen key={openedId(info.match)} match={info.match} session={session.session} onOpen={() => markOpened(openedId(info.match))} />
      </Shell>
    );
  }

  if (info?.match && !sent) {
    return (
      <MatchScoring
        key={info.match.id}
        match={info.match}
        session={session.session}
        help={help}
        requests={requests}
        skewMs={skewMs}
        onRequestsChanged={onRequestsChanged}
        onSignedOut={signOut}
        keepAwake={keepAwake}
        onKeepAwake={setKeepAwake}
        onClosed={(msg) => {
          const closedId = info.match.id;
          setNotice(msg || 'The organizer closed this match, so the score here was not sent.');
          setInfo((i) => (i ? { ...i, match: null } : i));
          poll();
          // Moved to another umpire, or taken back: say which.
          if (!msg) {
            umpireMatchStatus(session.session, closedId)
              .then((res) => {
                if (res?.status === 'reassigned' || res?.status === 'cancelled') {
                  setNotice(`${matchGoneNotice(res.status)} The score on this phone was not sent.`);
                }
              })
              .catch(() => {});
          }
        }}
        onQueued={(entry) => {
          if (entry.done) {
            setSent(entry);
            setInfo((i) => (i ? { ...i, match: null } : i));
            poll();
          } else {
            writeJson(pendingKey(token), entry);
            setPending(entry);
          }
        }}
      />
    );
  }

  return (
    <Shell umpireName={umpireName} onSignOut={userSignOut} offline={offline}>
      {sent && (
        <div className="mb-5 rounded-2xl bg-emerald-500/15 p-5 text-center">
          <CheckCircle2 size={32} className="mx-auto text-emerald-300" />
          <p className="mt-2 text-lg font-extrabold">Result sent to the organizer</p>
          <p className="mt-1 text-3xl font-black tabular-nums text-[#e4f14a]">{resultHeadline(sent).score}</p>
          {resultHeadline(sent).winner && <p className="mt-0.5 text-sm font-bold text-white">{resultHeadline(sent).winner} won</p>}
          <p className="mt-1 text-sm text-white/70">Signed by {sent.payload.signerName}</p>
          <button type="button" onClick={() => setSent(null)} className={`mt-4 min-h-12 w-full rounded-xl bg-white px-4 text-sm font-bold text-ink-900 ${btn}`}>
            {info?.match ? 'Next match is ready →' : 'Done'}
          </button>
        </div>
      )}
      {notice && (
        <div className="mb-5 rounded-2xl bg-amber-500/15 p-4 text-sm font-semibold text-amber-100">
          {notice}
          <button type="button" onClick={() => setNotice(null)} className="mt-2 block text-xs underline">
            OK
          </button>
        </div>
      )}
      {!sent && away && (
        <AwayScreen
          session={session.session}
          away={away}
          skewMs={skewMs}
          onBack={() => {
            setInfo((i) => (i ? { ...i, away: null } : i));
            poll();
          }}
        />
      )}
      {!sent && !away && (
        <div className="rounded-3xl border border-white/10 bg-white/[0.04] p-6 text-center">
          <p className="text-sm text-white/60">{eventName}</p>
          <p className="mt-1 text-2xl font-extrabold">Hi {umpireName?.split(' ')[0] || 'umpire'}</p>
          <div className="my-6 flex justify-center">
            <span className="relative flex h-4 w-4">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#e4f14a] opacity-60" />
              <span className="relative inline-flex h-4 w-4 rounded-full bg-[#e4f14a]" />
            </span>
          </div>
          {onDeck ? (
            <UpNextCard onDeck={onDeck} />
          ) : (
            <>
              <p className="text-base font-black uppercase tracking-wide">{loaded ? 'Waiting for next match' : 'Connecting…'}</p>
              <p className="mt-1 text-sm text-white/65">{offline ? 'No signal right now — reconnecting by itself.' : 'Your device is connected to the tournament.'}</p>
              <p className="mt-1 text-sm text-white/55">Keep notifications enabled to receive your next match assignment.</p>
            </>
          )}
          <DeviceStatus
            eventName={eventName}
            umpireName={umpireName}
            offline={offline}
            loaded={loaded}
            lastSyncAt={lastSyncAt}
            alertsState={alerts.state}
            devices={alerts.devices ?? info?.devices ?? null}
            onDeck={onDeck}
          />
          <MatchAlerts alerts={alerts} />
          {alerts.state === 'on' && <TestAlertButton session={session.session} />}
          <div className="mt-3 text-left">
            <KeepAwakeSwitch on={keepAwake} onChange={setKeepAwake} />
          </div>
          <div className="mt-4">
            <HelpStatus requests={requests} help={help} onChanged={() => poll()} />
          </div>
          {/* Help is mostly needed during a match (the Help button in the
              scorer); between matches it's just a quiet link. */}
          {!hasOpenRequest && (
            <button type="button" onClick={() => setHelpOpen(true)} className="mt-3 text-xs font-semibold text-white/50 underline">
              Need the head umpire?
            </button>
          )}
          {helpOpen && (
            <HelpSheet help={help} teams={null} requests={requests} onChanged={onRequestsChanged} onClose={() => setHelpOpen(false)} />
          )}
          <TakeBreak
            session={session.session}
            onAway={(res) => {
              if (!res) return signOut();
              if (res.server_now) setSkewMs(Date.parse(res.server_now) - Date.now());
              setInfo((i) => ({ ...(i || {}), away: res.away }));
            }}
          />
        </div>
      )}
    </Shell>
  );
}

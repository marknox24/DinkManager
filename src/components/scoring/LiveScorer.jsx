import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, BarChart3, Check, Megaphone, RotateCcw, Smartphone, Timer, Trophy, Undo2, Volume2, VolumeX, X } from 'lucide-react';
import { numberWord, other, playerName, scoreCall, shortName, spokenCall, spokenScore, spokenTeam, teamLabel } from '../../utils/liveScoring';
import { StatsTable } from './ScoreSummary';
import { TEAM_STYLE } from './teamStyle';
import { useWakeLock } from './useLiveScore';
import { prefetchCalls, useAnnouncer } from './useAnnouncer';
import { usePortrait, unlockLandscape } from './useLandscape';
import CourtDiagram from './CourtDiagram';
import TimeoutTimer from './TimeoutTimer';

// First name only, to fit the call bar: "Ana Cruz" → "Ana".
const first = (n) => (/^player \d+$/i.test(n) ? n : n.split(' ')[0]);
const dash = (call) => call.split('-').join('–');
const buzz = () => navigator.vibrate?.(15);
const tap = { WebkitTapHighlightColor: 'transparent', touchAction: 'manipulation' };
// Press feedback shared by every control: quick, subtle, transform-only.
const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// One team's side of the screen. The serving team's panel is the big POINT
// button; the receiving team's score is shown but can't be tapped (only the
// serving side scores).
function TeamPanel({ team, setup, state, onPoint }) {
  const style = TEAM_STYLE[team];
  const serving = state.servingTeam === team && !state.gameOver;
  const won = state.gameOver && state.winner === team;
  const doubles = setup.type === 'doubles';
  const body = (
    <>
      <span className={`flex w-full items-center justify-center gap-1.5 truncate text-[14px] font-extrabold ${serving ? 'text-white' : 'text-white/60'}`}>
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${serving ? 'bg-white' : style.bg}`} />
        <span className="truncate">{teamLabel(setup, team)}</span>
      </span>
      <span className={`font-black tabular-nums leading-none tracking-tight ${serving || won ? 'text-white' : 'text-white/45'}`} style={{ fontSize: 'min(20vw, 36vh)' }}>
        {state.score[team]}
      </span>
      <span
        className={`rounded-full px-3 py-1 text-[11px] font-extrabold uppercase tracking-[0.12em] ${
          serving ? 'bg-white text-ink-900' : won ? 'bg-[#e4f14a] text-ink-900' : 'bg-white/10 text-white/50'
        }`}
      >
        {state.gameOver ? (won ? 'Winner' : 'Final') : serving ? `Point${doubles ? ` · S${state.serverNumber}` : ''}` : 'Receiving'}
      </span>
    </>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2">
      {serving ? (
        <button
          type="button"
          onClick={() => {
            buzz();
            onPoint();
          }}
          className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-[1.75rem] p-3 shadow-lg shadow-black/30 select-none ${press} active:scale-[0.98] ${style.button}`}
          style={tap}
          aria-label={`Point to ${setup.teams[team].name}`}
        >
          {body}
        </button>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 rounded-[1.75rem] border border-white/10 bg-white/[0.04] p-3 select-none" aria-disabled="true">
          {body}
        </div>
      )}
    </div>
  );
}

function TimeoutButton({ team, setup, state, onTimeout }) {
  const style = TEAM_STYLE[team];
  const left = state.timeoutsLeft[team];
  return (
    <button
      type="button"
      onClick={() => onTimeout(team)}
      disabled={state.gameOver || left <= 0}
      className={`flex min-h-[4.5rem] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl bg-white/[0.07] px-1 text-white/85 disabled:opacity-35 ${press}`}
      style={tap}
      aria-label={`Timeout ${setup.teams[team].name}, ${left} left`}
    >
      <span className="flex items-center gap-1 text-[12px] font-bold">
        <Timer size={14} /> Timeout
      </span>
      <span className="max-w-full truncate text-[10px] font-semibold text-white/50">{teamLabel(setup, team)}</span>
      <span className="flex gap-1">
        {Array.from({ length: state.maxTimeouts }, (_, i) => (
          <span key={i} className={`h-2 w-2 rounded-full ${i < left ? style.bg : 'bg-white/15'}`} />
        ))}
      </span>
    </button>
  );
}

function Tool({ icon: Icon, label, onClick, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl bg-white/[0.07] px-1 text-[11px] font-bold text-white/85 disabled:opacity-35 ${press}`}
      style={tap}
    >
      <Icon size={17} />
      <span className="max-w-full truncate">{label}</span>
    </button>
  );
}

function IconButton({ label, onClick, children, tone = '' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${tone || 'bg-white/[0.07] text-white/80'} ${press}`}
      style={tap}
    >
      {children}
    </button>
  );
}

// Asked before anything changes, so a stray drag or tap on the court can't
// switch stacking on or off by accident.
function StackConfirm({ setup, state, pending, onCancel, onConfirm }) {
  const { team, right } = pending;
  const teamName = teamLabel(setup, team);
  const stopping = right == null;
  const already = state.stack?.[team] != null;
  const rightName = !stopping && shortName(playerName(setup, team, right));
  const leftName = !stopping && shortName(playerName(setup, team, 1 - right));
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-3" onClick={onCancel}>
      <div
        className="w-full max-w-sm rounded-3xl bg-white p-5 text-ink-900 shadow-2xl transition-[opacity,transform] duration-200 ease-out starting:scale-95 starting:opacity-0"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="stack-title"
      >
        <p id="stack-title" className="text-lg font-extrabold">
          {stopping ? `Stop stacking for ${teamName}?` : already ? `Change ${teamName}'s stacking sides?` : `Is ${teamName} stacking?`}
        </p>
        <p className="mt-1.5 text-[14px] leading-snug text-ink-600">
          {stopping ? (
            'The court goes back to showing both players in the service courts the score puts them in.'
          ) : (
            <>
              <b className="text-ink-900">{rightName}</b> plays the right side and <b className="text-ink-900">{leftName}</b> the left, whatever the score. Who serves and receives, and from which court, still follows the rules: a dashed box shows where they must be.
            </>
          )}
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} className={`min-h-12 flex-1 rounded-xl border border-ink-200 text-[15px] font-bold text-ink-700 ${press}`}>
            Cancel
          </button>
          <button type="button" onClick={onConfirm} autoFocus className={`min-h-12 flex-1 rounded-xl bg-ink-900 text-[15px] font-bold text-white ${press}`}>
            {stopping ? 'Stop stacking' : 'Yes, stacking'}
          </button>
        </div>
      </div>
    </div>
  );
}

// The live scoring screen, landscape-first and dark for courtside glare:
// serving team's POINT on its side, the score call and court in the middle,
// FAULT and the umpire's tools underneath. Every tap is spoken through the
// device's speaker (or a paired Bluetooth speaker).
export default function LiveScorer({ title, setup, state, stats, actions, onUndo, onExit, gameOverActions, statusSlot = null, extraTool = null, keepAwake = true }) {
  const [showStats, setShowStats] = useState(false);
  const [forcePortrait, setForcePortrait] = useState(false);
  const [timeoutClosedAt, setTimeoutClosedAt] = useState(null);
  // Event count the score was last called at; anything newer needs a call.
  const [calledAt, setCalledAt] = useState(-1);
  const [pendingStack, setPendingStack] = useState(null); // { team, right }
  const portrait = usePortrait();
  const { muted, setMuted, announce } = useAnnouncer();
  // keepAwake: the umpire phone's "Keep screen on while scoring" setting.
  useWakeLock(keepAwake && !state.gameOver);

  // Speak after every new event; a smaller count means Undo, so say the
  // restored score as a correction.
  const prevCount = useRef(state.eventCount);
  useEffect(() => {
    const prev = prevCount.current;
    prevCount.current = state.eventCount;
    if (state.eventCount === prev) return;
    announce(state.eventCount < prev ? `Correction. ${spokenScore(state, setup)}.` : spokenCall(state, setup));
    if (state.eventCount < prev) setCalledAt(state.eventCount);
    // Stacking doesn't change the score, so an already-called score stays called.
    else if (state.lastEvent?.type === 'stack') setCalledAt((c) => (c === prev ? state.eventCount : c));
  }, [state, setup, announce]);

  // While a rally is played, fetch the calls that can come next, so a human
  // voice answers the instant the umpire taps (no-op with the device voice).
  useEffect(() => {
    if (muted || state.gameOver) return;
    const team = (t) => spokenTeam(setup, t);
    const next = [scoreCall(state, setup), 'Point.', 'Side out.', 'Second server.', 'Point. Switch ends.', 'Ten seconds.', 'Time. Players ready.', `Timeout, ${team('A')}.`, `Timeout, ${team('B')}.`];
    if (state.gamePoint) {
      const srv = state.servingTeam;
      next.push(`Game. ${team(srv)} wins, ${numberWord(state.score[srv] + 1)} to ${numberWord(state.score[other(srv)])}.`);
    }
    prefetchCalls(next);
  }, [state, setup, muted]);

  useEffect(() => () => unlockLandscape(), []);

  const doubles = setup.type === 'doubles';
  const leftTeam = state.endsSwapped ? 'B' : 'A';
  const rightTeam = leftTeam === 'A' ? 'B' : 'A';
  const last = state.lastEvent;
  const timeoutOpen = last?.type === 'timeout' && last.at && timeoutClosedAt !== last.at && !state.gameOver;
  const faultLabel = !doubles || state.serverNumber === 2 ? 'Side out' : 'Server 2';
  const needsCall = !state.gameOver && calledAt !== state.eventCount;
  const serverName = shortName(playerName(setup, state.servingTeam, state.serverPlayer));
  const receiverName = shortName(playerName(setup, state.receivingTeam, state.receiverPlayer));
  const callScore = () => {
    announce(scoreCall(state, setup));
    setCalledAt(state.eventCount);
  };

  if (portrait && !forcePortrait) {
    return (
      <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-[#0b1120] p-6 text-center text-white">
        <Smartphone size={44} className="rotate-90 text-white/70" />
        <p className="text-xl font-extrabold">Turn your phone sideways</p>
        <p className="max-w-xs text-sm text-white/60">The scorer is laid out for landscape: one team on each side, the court in the middle.</p>
        <p className="text-5xl font-black tabular-nums tracking-tight text-[#e4f14a]">{dash(state.call)}</p>
        <div className="flex gap-2">
          {onExit && (
            <button type="button" onClick={onExit} className={`min-h-12 rounded-xl bg-white/10 px-4 text-sm font-bold ${press}`}>
              Close
            </button>
          )}
          <button type="button" onClick={() => setForcePortrait(true)} className={`min-h-12 rounded-xl bg-white px-4 text-sm font-bold text-ink-900 ${press}`}>
            Use portrait anyway
          </button>
        </div>
      </div>
    );
  }

  const callBar = (
    <div className="flex items-stretch gap-2">
      {state.gameOver ? (
        <div className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl bg-white/[0.06] px-3 py-1.5">
          <span className="text-[clamp(2rem,9vh,3.25rem)] font-black leading-none tabular-nums tracking-tight text-[#e4f14a]">
            {Math.max(state.score.A, state.score.B)}–{Math.min(state.score.A, state.score.B)}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-[14px] font-extrabold text-white">
            <Trophy size={16} className="shrink-0 text-[#e4f14a]" /> <span className="truncate">{teamLabel(setup, state.winner)} {setup.type === 'singles' ? 'wins' : 'win'}</span>
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={callScore}
          className={`relative flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-3 py-1.5 text-left transition-[background-color,box-shadow,transform] duration-200 ease-out active:scale-[0.98] ${
            needsCall ? 'bg-[#e4f14a]/[0.12] shadow-[inset_0_0_0_2px_#e4f14a]' : 'bg-white/[0.06]'
          }`}
          style={tap}
          aria-label={`Call the score ${state.call}, serve`}
        >
          <span className="text-[clamp(2rem,9vh,3.25rem)] font-black leading-none tabular-nums tracking-tight text-[#e4f14a]">{dash(state.call)}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] leading-snug text-white/70">
              <b className="font-extrabold text-white">{first(serverName)}</b> serves {state.side} → <b className="font-extrabold text-white">{first(receiverName)}</b>
            </span>
            <span className={`mt-0.5 flex items-center gap-1 text-[11px] font-extrabold uppercase tracking-[0.1em] ${needsCall ? 'text-[#e4f14a]' : 'text-white/40'}`}>
              {needsCall ? (
                <>
                  <Megaphone size={12} /> Players ready? Tap to call
                </>
              ) : (
                <>
                  <Check size={12} /> Called{state.gamePoint ? ' · game point' : ''}
                </>
              )}
            </span>
          </span>
        </button>
      )}
      <div className="flex flex-col justify-between gap-1">
        <IconButton label={muted ? 'Turn voice on' : 'Turn voice off'} onClick={() => setMuted(!muted)} tone={muted ? 'bg-rose-500/20 text-rose-300' : ''}>
          {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </IconButton>
        {statusSlot}
      </div>
    </div>
  );

  const centre = (
    <div className="flex min-h-0 min-w-0 flex-col gap-2">
      {callBar}

      {state.switchDue && !state.gameOver && (
        <button
          type="button"
          onClick={actions.switchEnds}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-amber-400 px-3 text-[13px] font-extrabold text-ink-900 ${press}`}
          style={tap}
        >
          <ArrowLeftRight size={16} /> Switch ends now · tap when the teams have changed
        </button>
      )}

      <div className="flex min-h-0 flex-1 items-center justify-center">
        {state.gameOver ? (
          <div className="flex max-h-full w-full flex-col gap-2 overflow-y-auto rounded-2xl bg-white p-3 text-ink-900">
            <p className="text-[13px] font-bold text-ink-700">Check the final score, then finish. Tapped by mistake? Undo below.</p>
            {gameOverActions}
          </div>
        ) : (
          <CourtDiagram setup={setup} state={state} onPickServer={actions.setServer} onStack={(team, right) => setPendingStack({ team, right })} />
        )}
      </div>

      {!state.gameOver && (
        <div className="flex gap-1.5">
          <TimeoutButton team={leftTeam} setup={setup} state={state} onTimeout={actions.timeout} />
          <button
            type="button"
            onClick={() => {
              buzz();
              actions.fault();
            }}
            className={`flex min-h-[4.5rem] flex-[3] flex-col items-center justify-center rounded-2xl bg-amber-500 px-2 text-white shadow-lg shadow-black/30 active:bg-amber-600 ${press} active:scale-[0.98]`}
            style={tap}
          >
            <span className="text-[clamp(1.5rem,6.5vh,2.25rem)] font-black leading-none tracking-wide">FAULT</span>
            <span className="mt-1 text-[12px] font-extrabold text-white/90">→ {faultLabel}</span>
          </button>
          <TimeoutButton team={rightTeam} setup={setup} state={state} onTimeout={actions.timeout} />
        </div>
      )}

      <div className="flex gap-1.5">
        <Tool icon={Undo2} label="Undo" onClick={onUndo} disabled={!state.eventCount} />
        {!state.gameOver && <Tool icon={ArrowLeftRight} label="Switch" onClick={actions.switchEnds} />}
        {!state.gameOver && <Tool icon={RotateCcw} label="Side out" onClick={actions.sideOut} />}
        <Tool icon={BarChart3} label="Stats" onClick={() => setShowStats(true)} />
        {extraTool}
        {onExit && <Tool icon={X} label="Close" onClick={onExit} />}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[60] bg-[#0b1120] p-2 text-white"
      style={{
        paddingLeft: 'max(0.5rem, env(safe-area-inset-left))',
        paddingRight: 'max(0.5rem, env(safe-area-inset-right))',
        paddingTop: 'max(0.5rem, env(safe-area-inset-top))',
        paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))',
      }}
    >
      <h1 className="sr-only">{title}</h1>
      {portrait ? (
        <div className="flex h-full flex-col gap-2 overflow-y-auto">
          {centre}
          <div className="grid min-h-[16rem] grid-cols-2 gap-2">
            <TeamPanel team={leftTeam} setup={setup} state={state} onPoint={actions.point} />
            <TeamPanel team={rightTeam} setup={setup} state={state} onPoint={actions.point} />
          </div>
        </div>
      ) : (
        <div className="grid h-full grid-cols-[minmax(0,0.85fr)_minmax(0,2fr)_minmax(0,0.85fr)] gap-2">
          <TeamPanel team={leftTeam} setup={setup} state={state} onPoint={actions.point} />
          {centre}
          <TeamPanel team={rightTeam} setup={setup} state={state} onPoint={actions.point} />
        </div>
      )}

      {timeoutOpen && <TimeoutTimer teamName={teamLabel(setup, last.team)} at={last.at} announce={announce} onDone={() => setTimeoutClosedAt(last.at)} />}

      {pendingStack && (
        <StackConfirm
          setup={setup}
          state={state}
          pending={pendingStack}
          onCancel={() => setPendingStack(null)}
          onConfirm={() => {
            actions.stack(pendingStack.team, pendingStack.right);
            setPendingStack(null);
          }}
        />
      )}

      {showStats && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3" onClick={() => setShowStats(false)}>
          <div className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-3 text-ink-900" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-extrabold">Serve stats</p>
              <button type="button" onClick={() => setShowStats(false)} className="flex h-9 w-9 items-center justify-center rounded-full bg-ink-100" aria-label="Close stats">
                <X size={15} />
              </button>
            </div>
            <StatsTable setup={setup} stats={stats} compact />
          </div>
        </div>
      )}
    </div>
  );
}

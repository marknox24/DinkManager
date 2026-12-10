import { useEffect, useState } from 'react';
import { Anchor, ClipboardCheck, Play, Volume2 } from 'lucide-react';
import { DEFAULT_SETUP, replay, teamLabel } from '../../utils/liveScoring';
import { UMPIRE_WIN_BY, winByLabel } from '../../utils/umpirePhone';
import CourtDiagram from './CourtDiagram';
import { TEAM_STYLE } from './teamStyle';
import { canSpeak, currentHumanVoice, humanChoice, prefetchCalls, readVoiceId, saveVoice, speak, useHumanVoices, useVoices } from './useAnnouncer';

const segBtn = (on) =>
  `flex-1 rounded-lg px-3 py-2 text-sm font-bold transition ${on ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'}`;
const input =
  'w-full rounded-lg border border-ink-200 bg-white px-3 py-2.5 text-[15px] text-ink-900 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100';

// Game setup. `initial` prefills it (from a tournament match); `lockTeams`
// keeps team names fixed and hides singles/doubles, because those come from
// the match itself. `lockedRules` (a line of text) replaces the game-length
// and timeout choices when the organizer already set them for the category.
export default function ScorerSetup({ initial, lockTeams = false, lockedRules = null, onStart, onCancel, startLabel = 'Start game' }) {
  const [setup, setSetup] = useState(() => structuredClone(initial || DEFAULT_SETUP));
  const voices = useVoices();
  const humanVoices = useHumanVoices();
  const [voiceId, setVoiceId] = useState(readVoiceId);
  // What the picker shows: the human voice in use, else the device voice.
  const activeHuman = currentHumanVoice();
  const selectedValue = activeHuman
    ? humanChoice(activeHuman)
    : (voices.find((v) => v.voiceURI === voiceId) || voices[0])?.voiceURI || '';
  const doubles = setup.type === 'doubles';
  const opening = doubles ? 'Zero. Zero. Two. Serve.' : 'Zero. Zero. Serve.';

  // Get the first calls of the game ready while the umpire fills this in.
  useEffect(() => {
    prefetchCalls(['Players ready.', `Players ready. ${opening}`, opening, 'Point.', 'Side out.', 'Second server.']);
  }, [activeHuman, humanVoices.length, opening]);

  const setTeam = (team, patch) => setSetup((s) => ({ ...s, teams: { ...s.teams, [team]: { ...s.teams[team], ...patch } } }));
  const setPlayer = (team, idx, name) =>
    setSetup((s) => {
      const players = [...(s.teams[team].players || [])];
      players[idx] = name;
      return { ...s, teams: { ...s.teams, [team]: { ...s.teams[team], players } } };
    });

  const submit = (e) => {
    e.preventDefault();
    onStart(setup);
  };

  return (
    <form onSubmit={submit} className="mx-auto flex w-full max-w-md flex-col gap-5">
      {!lockTeams && (
        <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
          <button type="button" className={segBtn(!doubles)} onClick={() => setSetup((s) => ({ ...s, type: 'singles' }))}>
            Singles
          </button>
          <button type="button" className={segBtn(doubles)} onClick={() => setSetup((s) => ({ ...s, type: 'doubles' }))}>
            Doubles
          </button>
        </div>
      )}

      {['A', 'B'].map((team) => {
        const style = TEAM_STYLE[team];
        const rightIdx = setup.startRight?.[team] ?? 0;
        return (
          <fieldset key={team} className={`rounded-2xl border-2 ${style.border} bg-white p-4`}>
            <legend className={`px-1 text-xs font-extrabold uppercase tracking-wide ${style.text}`}>Team {team}</legend>
            {lockTeams ? (
              <p className="text-[15px] font-bold text-ink-900">{setup.teams[team].name}</p>
            ) : (
              <input
                className={input}
                value={setup.teams[team].name}
                onChange={(e) => setTeam(team, { name: e.target.value })}
                placeholder={`Team ${team} name`}
                aria-label={`Team ${team} name`}
              />
            )}
            {doubles && (
              <div className="mt-3 flex flex-col gap-2">
                {[0, 1].map((idx) => {
                  const isBase = rightIdx === idx;
                  return (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        className={input}
                        value={setup.teams[team].players?.[idx] || ''}
                        onChange={(e) => setPlayer(team, idx, e.target.value)}
                        placeholder={`Player ${idx + 1}`}
                        aria-label={`Team ${team} player ${idx + 1}`}
                      />
                      <button
                        type="button"
                        onClick={() => setSetup((s) => ({ ...s, startRight: { ...s.startRight, [team]: idx } }))}
                        aria-pressed={isBase}
                        className={`flex h-11 w-24 shrink-0 items-center justify-center gap-1 rounded-full text-[12px] font-extrabold transition active:scale-[0.97] ${
                          isBase ? `${style.bg} text-white shadow-sm` : 'border border-ink-200 bg-white text-ink-500'
                        }`}
                      >
                        <Anchor size={13} /> {isBase ? 'Base' : 'Set base'}
                      </button>
                    </div>
                  );
                })}
                <p className="text-[12px] leading-snug text-ink-500">
                  The <b>base</b> starts in the right court. Whenever this team's score is even, the base must be back in the right court, so stacking is easy to check.
                </p>
              </div>
            )}
          </fieldset>
        );
      })}

      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">First to serve</p>
        <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
          {['A', 'B'].map((team) => (
            <button key={team} type="button" className={segBtn(setup.firstServer === team)} onClick={() => setSetup((s) => ({ ...s, firstServer: team }))}>
              <span className="block truncate">{teamLabel(setup, team)}</span>
            </button>
          ))}
        </div>
        {doubles && <p className="mt-1.5 text-xs text-ink-500">Doubles starts at 0-0-2: the first serving team gets only one server.</p>}
      </div>

      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Starting positions</p>
        <CourtDiagram setup={setup} state={replay(setup, [])} />
        <p className="mt-1.5 text-xs text-ink-500">
          {doubles ? '★ marks each base player. ' : ''}The yellow ring is the first server; the arrow shows who receives.
        </p>
      </div>

      {lockedRules ? (
        <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 p-3">
          <ClipboardCheck size={18} className="mt-0.5 shrink-0 text-emerald-700" />
          <div>
            <p className="text-sm font-bold text-emerald-900">{lockedRules}</p>
            <p className="text-xs text-emerald-800">Set by the organizer for this category</p>
          </div>
        </div>
      ) : (
      <>
      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Game to</p>
        <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
          {[11, 15, 21].map((t) => (
            <button key={t} type="button" className={segBtn(setup.target === t)} onClick={() => setSetup((s) => ({ ...s, target: t }))}>
              {t}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Winning point</p>
        <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
          {UMPIRE_WIN_BY.map((w) => (
            <button key={w} type="button" className={segBtn((setup.winBy ?? 1) === w)} onClick={() => setSetup((s) => ({ ...s, winBy: w }))}>
              {winByLabel(w)}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-ink-500">
          {(setup.winBy ?? 1) === 2
            ? `Keep playing until one team leads by 2 (${setup.target}-${setup.target - 2}, ${setup.target + 1}-${setup.target - 1}…)`
            : `First to ${setup.target} wins, even ${setup.target}-${setup.target - 1}`}{' '}
          · side-out scoring
        </p>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-ink-500">Timeouts per team</p>
        <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
          {[0, 1, 2, 3].map((n) => (
            <button key={n} type="button" className={segBtn((setup.timeouts ?? 0) === n)} onClick={() => setSetup((s) => ({ ...s, timeouts: n }))}>
              {n}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-ink-500">60 seconds each</p>
      </div>
      </>
      )}

      {canSpeak() && (
        <div className="flex flex-col gap-2 rounded-2xl border border-ink-100 bg-white p-3">
          <div className="flex items-center gap-2">
            <Volume2 size={18} className="shrink-0 text-brand-600" />
            <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink-600">
              Calls are spoken out loud. Pair a Bluetooth speaker to this device and turn the volume up.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(humanVoices.length > 0 || voices.length > 0) && (
              <select
                value={selectedValue}
                onChange={(e) => {
                  setVoiceId(e.target.value);
                  saveVoice(e.target.value);
                  speak(opening, { wait: 8000 });
                }}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-ink-200 bg-white px-2 text-[14px] text-ink-900"
                aria-label="Voice"
              >
                {humanVoices.length > 0 && (
                  <optgroup label="Human voices (need internet)">
                    {humanVoices.map((v) => (
                      <option key={v.id} value={humanChoice(v.id)}>
                        {v.name}
                        {v.gender || v.note ? ` · ${[v.gender, v.note].filter(Boolean).join(', ')}` : ''}
                      </option>
                    ))}
                  </optgroup>
                )}
                {voices.length > 0 && (
                  <optgroup label={humanVoices.length > 0 ? 'This device (works offline)' : 'Voice'}>
                    {voices.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            )}
            <button
              type="button"
              onClick={() => speak(`Players ready. ${opening}`, { wait: 8000 })}
              className="min-h-11 shrink-0 rounded-full border border-ink-200 px-3 text-xs font-bold text-ink-700 active:scale-[0.97]"
            >
              Test speaker
            </button>
          </div>
          <p className="text-[11px] leading-snug text-ink-400">
            {humanVoices.length > 0
              ? 'Human voices sound like a real umpire. If the wifi drops, calls switch to this device\'s voice until it\'s back.'
              : 'For the most natural voice, download a "Premium" or "Enhanced" voice in your device settings (Accessibility › Spoken Content), then pick it here.'}
          </p>
        </div>
      )}

      <div className="flex gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} className="rounded-xl border border-ink-200 px-4 py-3 text-sm font-bold text-ink-600 hover:bg-ink-50">
            Cancel
          </button>
        )}
        <button type="submit" className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 py-3 text-[15px] font-bold text-white shadow-sm hover:bg-brand-700">
          <Play size={16} /> {startLabel}
        </button>
      </div>
    </form>
  );
}

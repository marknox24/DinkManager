import { Check, GitBranch, LayoutGrid, ListOrdered, PenLine, Repeat2, Shuffle, Trophy } from 'lucide-react';
import { MATCH_FORMATS } from '../../data/constants';
import { TEAM_EVENT_FORMATS } from '../../utils/teamRoster';

// The category Format as picture cards instead of a bare dropdown: every
// option says in one plain line how it plays and what it's good for, so a
// first-time organizer can choose without knowing tournament jargon. The
// stored value is still the format text (MATCH_FORMATS), so nothing else
// changes. "Custom" stays available as a small "type my own" link.
const FORMAT_INFO = {
  'Round Robin': {
    icon: LayoutGrid,
    title: 'Round Robin',
    body: 'Teams are put in groups. Everyone in a group plays each other once.',
    good: 'Most events. Everyone gets several games.',
    popular: true,
  },
  'Double Round Robin': {
    icon: Repeat2,
    title: 'Double Round Robin',
    body: 'Like Round Robin, but everyone in a group plays each other twice.',
    good: 'Small groups of 3–4 teams.',
  },
  'RR:Custom Match 1': {
    icon: ListOrdered,
    title: 'Round Robin, neighbours first',
    body: 'A Round Robin where Round 1 is 1 vs 2, 3 vs 4, 5 vs 6, and so on.',
    good: 'When you already set the order of teams.',
  },
  'Single Elimination': {
    icon: Trophy,
    title: 'Single Elimination',
    body: 'A knockout: lose once and you are out. Winners move on until the final.',
    good: 'Many teams, little time.',
  },
  'Double Elimination': {
    icon: GitBranch,
    title: 'Double Elimination',
    body: 'Lose twice and you are out. Everyone gets a second chance.',
    good: 'Fairer knockout, a bit longer.',
  },
  'Swiss System': {
    icon: Shuffle,
    title: 'Swiss System',
    body: 'Each round, teams with the same record play each other. No one is knocked out.',
    good: 'Big groups with a fixed number of rounds.',
  },
};

export const PICKABLE_FORMATS = MATCH_FORMATS.filter((f) => f !== 'Custom');

export function formatTitle(format) {
  return FORMAT_INFO[format]?.title ?? format;
}

export default function FormatPicker({ value, onChange, onCustom, teamEvent = false }) {
  const formats = teamEvent ? TEAM_EVENT_FORMATS : PICKABLE_FORMATS;
  return (
    <div className="flex flex-col gap-2">
      {teamEvent && (
        <p className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900 ring-1 ring-sky-100">
          Team events play a round robin in groups. For semifinals and a final (best of 3), turn on <b>Playoffs</b> below.
        </p>
      )}
      <div role="radiogroup" aria-label="Format" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {formats.map((f) => {
          const info = FORMAT_INFO[f] ?? { icon: LayoutGrid, title: f, body: '', good: '' };
          const Icon = info.icon;
          const on = value === f;
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => !on && onChange(f)}
              className={`press-scale flex min-h-[44px] items-start gap-3 rounded-2xl p-3 text-left ring-1 transition-colors ${
                on ? 'bg-brand-50 ring-2 ring-brand-500' : 'bg-white ring-ink-200 hover:bg-ink-50'
              }`}
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${on ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600'}`}
                aria-hidden="true"
              >
                <Icon size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-bold text-ink-900">{info.title}</span>
                  {info.popular && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">Most used</span>
                  )}
                </span>
                <span className="mt-0.5 block text-xs leading-snug text-ink-600">{info.body}</span>
                {info.good && <span className="mt-1 block text-[11px] font-semibold text-ink-500">Good for: {info.good}</span>}
              </span>
              <span
                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${on ? 'bg-brand-600 text-white' : 'ring-1 ring-ink-300'}`}
                aria-hidden="true"
              >
                {on && <Check size={12} strokeWidth={3} />}
              </span>
            </button>
          );
        })}
      </div>
      {!teamEvent && (
      <button
        type="button"
        onClick={onCustom}
        className="inline-flex items-center gap-1.5 self-start rounded-full px-2 py-1.5 text-xs font-semibold text-ink-500 transition hover:bg-ink-100 hover:text-ink-700"
      >
        <PenLine size={12} /> None of these? Type my own format
      </button>
      )}
    </div>
  );
}

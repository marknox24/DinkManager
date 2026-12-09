import { ArrowRight, Check, MonitorPlay, QrCode, CalendarClock } from 'lucide-react';

const press = 'transition-transform duration-150 ease-out active:scale-[0.97]';

// The organizer's "what do I do next" list on the event Overview. Each step
// says in plain words what it is, whether it's done, and has one button that
// goes straight to the right page. The first unfinished step is highlighted
// as the next thing to do; steps can still be opened in any order.
//
// steps: [{ id, title, what, status: 'done' | 'todo', detail, action, onClick }]
export default function SetupGuide({ steps, dayLinks }) {
  const nextIdx = steps.findIndex((s) => s.status !== 'done');
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const allDone = nextIdx === -1;

  return (
    <section className="rounded-3xl border border-ink-100 bg-white p-5 shadow-sm sm:p-6">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-ink-900">{allDone ? 'Your tournament is ready' : 'Set up your tournament'}</h2>
          <p className="text-sm text-ink-500">
            {allDone ? 'Every step is done. You can still go back and change anything.' : 'Follow these steps in order. Tap a step to open it.'}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="h-2 w-28 overflow-hidden rounded-full bg-ink-100" aria-hidden="true">
            <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-500 ease-out" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
          </div>
          <span className="text-xs font-bold tabular-nums text-ink-600">
            {doneCount} of {steps.length} done
          </span>
        </div>
      </div>

      <ol className="flex flex-col gap-2">
        {steps.map((s, i) => {
          const done = s.status === 'done';
          const isNext = i === nextIdx;
          return (
            <li key={s.id}>
              <button
                type="button"
                onClick={s.onClick}
                className={`group flex w-full items-center gap-3.5 rounded-2xl border px-4 text-left transition-colors ${done ? 'py-2.5 sm:py-3.5' : 'py-3.5'} ${
                  isNext ? 'border-brand-300 bg-brand-50/70 hover:bg-brand-50' : 'border-ink-100 bg-white hover:border-ink-200 hover:bg-ink-50/60'
                }`}
              >
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold ${
                    done ? 'bg-emerald-500 text-white' : isNext ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-500'
                  }`}
                >
                  {done ? <Check size={16} strokeWidth={3} /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className={`text-[15px] font-bold ${done ? 'text-ink-600' : 'text-ink-900'}`}>{s.title}</span>
                    {isNext && <span className="rounded-full bg-brand-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Next step</span>}
                  </span>
                  {/* Finished steps stay one line on phones so the next step is on screen. */}
                  <span className={`mt-0.5 text-[13px] leading-snug text-ink-500 ${done ? 'hidden sm:block' : 'block'}`}>{s.what}</span>
                  {s.detail && (
                    <span className={`mt-1 block text-xs font-semibold ${done ? 'text-emerald-700' : s.warn ? 'text-amber-700' : 'text-ink-600'}`}>{s.detail}</span>
                  )}
                </span>
                <span
                  className={`hidden shrink-0 items-center gap-1 rounded-full px-3.5 py-2 text-xs font-bold sm:inline-flex ${press} ${
                    isNext ? 'bg-brand-600 text-white shadow-sm group-hover:bg-brand-700' : 'border border-ink-200 text-ink-600 group-hover:border-ink-300'
                  }`}
                >
                  {done ? 'Review' : s.action} <ArrowRight size={13} />
                </span>
                <ArrowRight size={16} className="shrink-0 text-ink-300 sm:hidden" />
              </button>
            </li>
          );
        })}
      </ol>

      {dayLinks.length > 0 && (
        <div className="mt-5 border-t border-ink-100 pt-4">
          <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-ink-400">On tournament day</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {dayLinks.map((l) => {
              const Icon = { checkin: QrCode, schedule: CalendarClock, preview: MonitorPlay }[l.id];
              return (
                <button
                  key={l.id}
                  type="button"
                  onClick={l.onClick}
                  className={`flex items-start gap-2.5 rounded-2xl border border-ink-100 px-3.5 py-3 text-left hover:border-ink-200 hover:bg-ink-50/60 ${press}`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-ink-100 text-ink-600">
                    <Icon size={15} />
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-ink-800">{l.title}</span>
                    <span className="block text-xs leading-snug text-ink-500">{l.what}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

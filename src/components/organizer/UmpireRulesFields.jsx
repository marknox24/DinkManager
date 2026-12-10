import { Smartphone } from 'lucide-react';
import { MEDICAL_OPTIONS, UMPIRE_TARGETS, UMPIRE_TIMEOUTS, UMPIRE_WIN_BY, cleanUmpireRules, medicalMinutesFor, winByLabel } from '../../utils/umpirePhone';

const seg = (on) =>
  `min-w-0 flex-1 rounded-lg px-2 py-1.5 text-xs font-bold transition-colors duration-150 ${on ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'}`;

function Picker({ label, options, value, onChange, format = String }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-[11px] font-semibold text-ink-500">{label}</div>
      <div className="flex gap-1 rounded-xl bg-ink-100 p-1">
        {options.map((o) => (
          <button key={o} type="button" className={seg(value === o)} onClick={() => onChange(o)} aria-pressed={value === o}>
            {format(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

function StageRow({ title, rules, onChange }) {
  return (
    <div className="rounded-xl border border-ink-100 bg-white p-3">
      <div className="mb-2 text-xs font-bold text-ink-800">{title}</div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Picker label="Game to" options={UMPIRE_TARGETS} value={rules.target} onChange={(target) => onChange({ ...rules, target })} />
        <Picker label="Timeouts per team" options={UMPIRE_TIMEOUTS} value={rules.timeouts} onChange={(timeouts) => onChange({ ...rules, timeouts })} />
        <Picker label="Winning point" options={UMPIRE_WIN_BY} value={rules.winBy} onChange={(winBy) => onChange({ ...rules, winBy })} format={winByLabel} />
      </div>
    </div>
  );
}

// What the umpire phones play to in this category (categories.umpire_settings):
// set once here, so umpires only check the serve order and start. Round
// robin categories get separate pool / knockout rules; other formats one
// setting used for every match. Sudden death (first to the target) unless
// the organizer picks Slide 2 (win by 2).
export default function UmpireRulesFields({ value, onChange, hasKnockout }) {
  const pool = cleanUmpireRules(value?.pool);
  const knockout = cleanUmpireRules(value?.knockout ?? value?.pool);
  // Each part saves on its own: picking only the medical timeout must not
  // also lock the game rules on the phones.
  const save = (next) => onChange({ ...(value || {}), pool: next.pool, knockout: next.knockout });
  const medical = medicalMinutesFor(value);

  return (
    <div className="rounded-2xl border border-ink-100 bg-ink-50/60 p-3">
      <div className="mb-2.5 flex items-start gap-2">
        <Smartphone size={15} className="mt-0.5 shrink-0 text-brand-600" />
        <div>
          <div className="text-xs font-bold text-ink-700">Umpire phone match settings</div>
          <div className="text-[11px] text-ink-500">The umpire&rsquo;s phone uses these automatically. Side-out scoring. Sudden death: first to the target wins. Slide 2: win by 2.</div>
        </div>
      </div>
      {hasKnockout ? (
        <div className="flex flex-col gap-2">
          <StageRow title="Pool play" rules={pool} onChange={(r) => save({ pool: r, knockout })} />
          <StageRow title="Knockout (quarterfinal, semifinal, final)" rules={knockout} onChange={(r) => save({ pool, knockout: r })} />
        </div>
      ) : (
        <StageRow title="Every match" rules={pool} onChange={(r) => save({ pool: r, knockout: r })} />
      )}
      {!value?.pool && <p className="mt-2 text-[11px] text-ink-500">Not set yet — until you pick, the umpire chooses on the phone.</p>}
      <div className="mt-2 rounded-xl border border-ink-100 bg-white p-3">
        <div className="mb-2 text-xs font-bold text-ink-800">Medical timeout</div>
        <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-2">
          <Picker
            label="Length"
            options={MEDICAL_OPTIONS}
            value={medical}
            onChange={(m) => onChange({ ...(value || {}), medical_minutes: m })}
            format={(m) => `${m} min`}
          />
          <p className="text-[11px] text-ink-500">How long the countdown runs on the umpire&rsquo;s phone and on your screen.</p>
        </div>
      </div>
    </div>
  );
}

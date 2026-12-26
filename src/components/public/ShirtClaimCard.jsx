import { useState } from 'react';
import { CheckCircle2, Loader2, Shirt } from 'lucide-react';
import { useConfirm } from '../../context/ConfirmContext';

const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// The T-shirt step after checking in. One player sees their size in big
// letters to show at the T-shirt table, then taps "I got my shirt". A team
// ticks who received one. Claiming asks once more, because only the
// organizer can undo it.
export default function ShirtClaimCard({ items, team, name, continueLabel, onClaim, onContinue }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState('');
  const open = items.filter((i) => !i.claimed_at);
  const [skipped, setSkipped] = useState(() => new Set());
  const picked = open.filter((i) => !skipped.has(i.key));
  const done = open.length === 0;

  const toggle = (key) =>
    setSkipped((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const claim = async () => {
    const many = picked.length > 1;
    const ok = await confirm({
      title: many ? `Do you have all ${picked.length} shirts?` : 'Do you have the shirt now?',
      message: `Only tap yes when ${many ? 'the shirts are' : 'the shirt is'} in your hands. Only the organizer can undo this.`,
      confirmLabel: many ? 'Yes, we have them' : 'Yes, I have it',
      danger: false,
    });
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await onClaim(picked.map((i) => i.key));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const goOn = async () => {
    setMoving(true);
    try {
      await onContinue();
    } finally {
      setMoving(false);
    }
  };

  return (
    <div className="rounded-3xl border border-ink-100 bg-white p-6 shadow-sm">
      <p className="flex items-center justify-center gap-1.5 text-center text-sm font-semibold text-brand-700">
        <CheckCircle2 size={15} className="shrink-0" /> {team ? `${name} is checked in!` : `You're checked in, ${name}!`}
      </p>
      <h2 className="mt-3 text-center font-display text-lg font-bold text-ink-900">
        {done ? (team ? 'All shirts claimed' : 'T-shirt claimed') : team ? "Get your team's T-shirts" : 'Get your T-shirt'}
      </h2>

      {team ? (
        <ul className="mt-4 flex flex-col gap-2">
          {items.map((i) => {
            const on = !skipped.has(i.key);
            const label = (
              <>
                <span className="min-w-0 flex-1 break-words text-left text-sm font-semibold text-ink-800">{i.name}</span>
                <span className="shrink-0 rounded-lg bg-ink-100 px-2 py-1 text-xs font-bold text-ink-700">{i.size || 'No size'}</span>
              </>
            );
            return (
              <li key={i.key}>
                {i.claimed_at ? (
                  <div className="flex items-center gap-2.5 rounded-xl bg-emerald-50 px-3 py-2.5 ring-1 ring-emerald-200">
                    <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
                    {label}
                    <span className="shrink-0 text-xs font-semibold text-emerald-700">{timeOf(i.claimed_at)}</span>
                  </div>
                ) : (
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 ring-1 ring-ink-200">
                    <input type="checkbox" checked={on} onChange={() => toggle(i.key)} className="h-5 w-5 shrink-0 accent-brand-600" />
                    {label}
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className={`mx-auto mt-4 flex w-40 flex-col items-center rounded-2xl px-4 py-5 ring-1 ${done ? 'bg-emerald-50 text-emerald-800 ring-emerald-200' : 'bg-brand-50 text-brand-800 ring-brand-200'}`}>
          <Shirt size={26} />
          <span className="mt-1.5 text-xs font-semibold">{items[0]?.size ? 'Your size' : 'No size chosen'}</span>
          {items[0]?.size && <span className="font-display text-4xl font-bold leading-tight">{items[0].size}</span>}
          {done && <span className="mt-1 text-xs font-semibold">Claimed at {timeOf(items[0].claimed_at)}</span>}
        </div>
      )}

      {!done && (
        <p className="mt-4 text-center text-sm text-ink-600">
          Show this at the T-shirt table. {team ? 'Tick who got a shirt, then tap the button.' : 'Tap the button once you have your shirt.'}
        </p>
      )}
      {error && <p className="mt-3 text-center text-xs font-semibold text-rose-600">{error}</p>}

      {!done && (
        <button
          onClick={claim}
          disabled={busy || picked.length === 0}
          className="press-scale mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-5 py-3.5 text-sm font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60"
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Shirt size={16} />}
          {!team ? 'I got my shirt' : picked.length === 0 ? 'Tick who got a shirt' : `We got ${picked.length} ${picked.length === 1 ? 'shirt' : 'shirts'}`}
        </button>
      )}
      <button
        onClick={goOn}
        disabled={busy || moving}
        className={`press-scale flex w-full items-center justify-center gap-2 rounded-xl px-5 text-sm font-bold disabled:opacity-60 ${
          done ? 'mt-5 bg-brand-600 py-3.5 text-white hover:bg-brand-700' : 'mt-2 py-3 text-ink-600 hover:bg-ink-50'
        }`}
      >
        {moving && <Loader2 size={14} className="animate-spin" />} {done ? continueLabel : 'Get it later'}
      </button>
      {!done && <p className="mt-1 text-center text-xs text-ink-500">You can open this check-in page again to claim it.</p>}
    </div>
  );
}

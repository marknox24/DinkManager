import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { getEventMediaUrl } from '../../data/eventsApi';
import FormField from '../ui/FormField';

// Full-screen view of one shirt photo, so a size chart is readable on a
// phone. Closes on tap anywhere or Escape. Fades and scales in from 96%,
// never from nothing.
function PhotoViewer({ url, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Shirt photo"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 transition-opacity duration-200 ease-out starting:opacity-0"
    >
      <img
        src={url}
        alt="T-shirt"
        className="max-h-full max-w-full rounded-xl object-contain transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] starting:scale-[0.96] starting:opacity-0"
      />
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 active:scale-[0.97]"
      >
        <X size={18} />
      </button>
    </div>
  );
}

function SizeChips({ sizes, value, onChange, invalid, label }) {
  return (
    <div role="radiogroup" aria-label={label} aria-invalid={invalid || undefined} className="flex flex-wrap gap-1.5">
      {sizes.map((size) => {
        const on = value === size;
        return (
          <button
            key={size}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(on ? '' : size)}
            className={`min-w-12 rounded-xl px-3 py-2 text-sm font-bold transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] ${
              on
                ? 'bg-brand-600 text-white shadow-sm'
                : invalid
                  ? 'bg-rose-50/60 text-ink-600 ring-1 ring-rose-300'
                  : 'bg-white text-ink-600 ring-1 ring-ink-200 hover:ring-brand-300'
            }`}
          >
            {size}
          </button>
        );
      })}
    </div>
  );
}

// The T-shirt size question on the registration form: the organizer's
// shirt photos (design, size chart), then a size for each player.
export default function ShirtSizeField({ sizes, photos, required, isDoubles, player1, player2, onPlayer1, onPlayer2, errors = {} }) {
  const [viewing, setViewing] = useState(null);
  return (
    <div className="flex flex-col gap-3">
      {photos.length > 0 && (
        <p className="-mb-1 text-xs font-bold uppercase tracking-wide text-ink-500">
          Event T-shirt <span className="font-medium normal-case tracking-normal text-ink-400">· tap a photo to see it bigger</span>
        </p>
      )}
      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {photos.map((path) => (
            <button
              key={path}
              type="button"
              onClick={() => setViewing(getEventMediaUrl(path))}
              className="overflow-hidden rounded-xl ring-1 ring-ink-200 transition-transform duration-150 ease-out active:scale-[0.97]"
              aria-label="View shirt photo"
            >
              <img src={getEventMediaUrl(path)} alt="" className="aspect-square w-full object-cover" />
            </button>
          ))}
        </div>
      )}
      <FormField label={isDoubles ? 'Player 1 T-shirt size' : 'T-shirt size'} required={required} hint={required ? null : 'Optional'} error={errors.player1}>
        <SizeChips sizes={sizes} value={player1} onChange={onPlayer1} invalid={Boolean(errors.player1)} label="Player 1 T-shirt size" />
      </FormField>
      {isDoubles && (
        <FormField label="Player 2 T-shirt size" required={required} hint={required ? null : 'Optional'} error={errors.player2}>
          <SizeChips sizes={sizes} value={player2} onChange={onPlayer2} invalid={Boolean(errors.player2)} label="Player 2 T-shirt size" />
        </FormField>
      )}
      {viewing && <PhotoViewer url={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

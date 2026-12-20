import { useRef, useState } from 'react';
import { UserPlus } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';

function isDoublesFormat(matchType) {
  return /doubles/i.test(matchType || '');
}

export default function AddPlayerModal({ categories, defaultCategoryId, onAdd, onClose }) {
  const [categoryId, setCategoryId] = useState(defaultCategoryId || categories[0]?.id || '');
  const [player1, setPlayer1] = useState('');
  const nameRef = useRef(null);
  const [player2, setPlayer2] = useState('');
  const [clubName, setClubName] = useState('');
  const [rating, setRating] = useState('');
  const [saving, setSaving] = useState(false);
  const [addedCount, setAddedCount] = useState(0);

  const selectedCategory = categories.find((c) => c.id === categoryId);
  // Random partner categories take one player per entry; partners are drawn
  // on the Brackets page. The category is the player's level (3.0, 3.5...).
  const isRandomPartner = Boolean(selectedCategory?.random_partner);
  const isDoubles = isDoublesFormat(selectedCategory?.match_type) && !isRandomPartner;
  const ratingValue = rating.trim() === '' ? null : Number(rating);
  const ratingOk = ratingValue == null || (Number.isFinite(ratingValue) && ratingValue >= 0 && ratingValue <= 10);
  const canSave = player1.trim() && (!isDoubles || player2.trim()) && categoryId && ratingOk;

  const handleAdd = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      await onAdd({
        category_id: categoryId,
        player_name: player1.trim(),
        player2_name: isDoubles ? player2.trim() : null,
        club_name: clubName.trim() || null,
        ...(isRandomPartner && ratingValue != null ? { player_rating: Math.round(ratingValue * 100) / 100 } : {}),
      });
      setAddedCount((c) => c + 1);
      setPlayer1('');
      setPlayer2('');
      setClubName('');
      setRating('');
      nameRef.current?.focus();
    } catch {
      // The parent already surfaced why (toast or upgrade prompt); leaving
      // the fields filled lets the organizer retry without retyping.
    } finally {
      setSaving(false);
    }
  };

  // Enter adds the player and goes back to the name field, for quick entry.
  const onEnter = (e) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleAdd();
    }
  };

  return (
    <Modal open onClose={onClose} title="Add player" icon={UserPlus} maxWidth="max-w-md">
      <div className="flex flex-col gap-4">
        <FormField label="Category" hint={isRandomPartner ? 'Random partner: the category is the player’s level. Add one player at a time.' : undefined}>
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputClass}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.random_partner ? 'random partner' : c.match_type})
              </option>
            ))}
          </Select>
        </FormField>

        <FormField label={isDoubles ? 'Player 1 name' : 'Player name'}>
          <input ref={nameRef} value={player1} onChange={(e) => setPlayer1(e.target.value)} onKeyDown={onEnter} className={inputClass} autoFocus />
        </FormField>

        {isDoubles && (
          <FormField label="Player 2 name">
            <input value={player2} onChange={(e) => setPlayer2(e.target.value)} className={inputClass} />
          </FormField>
        )}

        {isRandomPartner && (
          <FormField label="Rating" hint="Optional, e.g. 3.25. Used to balance partners." error={ratingOk ? undefined : 'Enter a rating between 0 and 10.'}>
            <input value={rating} onChange={(e) => setRating(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" placeholder="e.g. 3.25" onKeyDown={onEnter} className={inputClass} />
          </FormField>
        )}

        <FormField label="Club name" hint="Optional">
          <input value={clubName} onChange={(e) => setClubName(e.target.value)} className={inputClass} />
        </FormField>

        {addedCount > 0 && (
          <p className="text-xs font-semibold text-brand-600">
            {addedCount} player{addedCount > 1 ? 's' : ''} added — approved automatically.
          </p>
        )}

        <div className="mt-1 flex justify-end gap-2.5">
          <button onClick={onClose} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100">
            Done
          </button>
          <button
            onClick={handleAdd}
            disabled={!canSave || saving}
            className="rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
          >
            {saving ? 'Adding…' : 'Add player'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

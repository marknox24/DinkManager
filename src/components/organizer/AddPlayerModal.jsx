import { useRef, useState } from 'react';
import { UserPlus } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import ShirtSizeField from '../public/ShirtSizeField';
import TeamRosterEditor from '../teams/TeamRosterEditor';
import LevelButtons from './LevelButtons';
import { blockedOf, blockedPairMessage, entryLevels } from '../../utils/partnerLevels';
import { isTeamEvent, normalizeRoster, rosterMax, rosterProblems, starterRoster } from '../../utils/teamRoster';

function isDoublesFormat(matchType) {
  return /doubles/i.test(matchType || '');
}

// shirtSizes: the sizes the event offers, when it asks for T-shirt sizes
// (null otherwise, and the size buttons aren't shown). One shirt per player:
// two on a doubles entry. Always optional here, since the organizer may not
// know the size yet.
export default function AddPlayerModal({ categories, defaultCategoryId, shirtSizes = null, onAdd, onClose }) {
  const [categoryId, setCategoryId] = useState(defaultCategoryId || categories[0]?.id || '');
  const [player1, setPlayer1] = useState('');
  const nameRef = useRef(null);
  const [player2, setPlayer2] = useState('');
  const [clubName, setClubName] = useState('');
  const [rating, setRating] = useState('');
  const [shirt1, setShirt1] = useState('');
  const [shirt2, setShirt2] = useState('');
  const [level1, setLevel1] = useState('');
  const [level2, setLevel2] = useState('');
  const [rosterRows, setRosterRows] = useState(starterRoster);
  const [saving, setSaving] = useState(false);
  const [addedCount, setAddedCount] = useState(0);

  const selectedCategory = categories.find((c) => c.id === categoryId);
  // Random partner categories take one player per entry; partners are drawn
  // on the Brackets page.
  const isRandomPartner = Boolean(selectedCategory?.random_partner);
  const isDoubles = isDoublesFormat(selectedCategory?.match_type) && !isRandomPartner;
  // Skill levels, when the category has them: one per player. Optional here,
  // since the organizer may not know them yet.
  const levels = entryLevels(selectedCategory);
  const chosen1 = levels.find((l) => l.name === level1)?.name || '';
  const chosen2 = isDoubles ? levels.find((l) => l.name === level2)?.name || '' : '';
  const pairBlocked = blockedPairMessage(isDoubles ? blockedOf(selectedCategory, levels) : [], chosen1, chosen2);
  // Team Event: a team name with its players (they can be added later).
  const isTeam = isTeamEvent(selectedCategory);
  const teamMax = rosterMax(selectedCategory);
  const rosterBlocker = isTeam ? rosterProblems(rosterRows, teamMax).find((p) => /twice|at most/.test(p)) : '';
  const ratingValue = rating.trim() === '' ? null : Number(rating);
  const ratingOk = ratingValue == null || (Number.isFinite(ratingValue) && ratingValue >= 0 && ratingValue <= 10);
  const canSave = player1.trim() && (!isDoubles || player2.trim()) && categoryId && ratingOk && !rosterBlocker;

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
        ...(shirtSizes && !isTeam ? { player1_shirt_size: shirt1 || null, player2_shirt_size: isDoubles ? shirt2 || null : null } : {}),
        ...(chosen1 ? { player_level: chosen1 } : {}),
        ...(chosen2 ? { player2_level: chosen2 } : {}),
        ...(isTeam ? { roster: normalizeRoster(rosterRows) } : {}),
      });
      setAddedCount((c) => c + 1);
      setPlayer1('');
      setPlayer2('');
      setClubName('');
      setRating('');
      setShirt1('');
      setShirt2('');
      setLevel1('');
      setLevel2('');
      setRosterRows(starterRoster());
      nameRef.current?.focus();
    } catch {
      // The parent already surfaced why (toast or upgrade prompt); leaving
      // the fields filled lets the organizer retry without retyping.
    } finally {
      setSaving(false);
    }
  };

  // Enter adds the player and goes back to the name field, for quick entry.
  // Not while a T-shirt size or level is still unpicked, so it isn't skipped
  // by accident; the Add button still works without one.
  const shirtUnpicked = shirtSizes && !isTeam && (!shirt1 || (isDoubles && !shirt2));
  const levelUnpicked = levels.length > 0 && (!chosen1 || (isDoubles && !chosen2));
  const onEnter = (e) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!shirtUnpicked && !levelUnpicked) handleAdd();
    }
  };

  return (
    <Modal open onClose={onClose} title={isTeam ? 'Add team' : 'Add player'} icon={UserPlus} maxWidth={isTeam ? 'max-w-lg' : 'max-w-md'}>
      <div className="flex flex-col gap-4">
        <FormField label="Category" hint={isRandomPartner ? 'Random partner: add one player at a time.' : undefined}>
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputClass}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.random_partner ? 'random partner' : c.match_type})
              </option>
            ))}
          </Select>
        </FormField>

        <FormField label={isTeam ? 'Team name' : isDoubles ? 'Player 1 name' : 'Player name'}>
          <input ref={nameRef} value={player1} onChange={(e) => setPlayer1(e.target.value)} onKeyDown={isTeam ? undefined : onEnter} className={inputClass} autoFocus />
        </FormField>

        {isTeam && (
          <div className="flex flex-col gap-1.5">
            <TeamRosterEditor value={rosterRows} onChange={setRosterRows} max={teamMax} shirtSizes={shirtSizes} error={rosterBlocker || undefined} idPrefix="add-roster" />
            <p className="text-[11px] text-ink-400">You can leave players blank and add them later with Edit.</p>
          </div>
        )}

        {levels.length > 0 && (
          <FormField label={isDoubles ? 'Player 1 level' : 'Skill level'} hint="Optional">
            <LevelButtons levels={levels} value={chosen1} onChange={setLevel1} label={isDoubles ? 'Player 1 level' : 'Skill level'} />
          </FormField>
        )}

        {isDoubles && (
          <FormField label="Player 2 name">
            <input value={player2} onChange={(e) => setPlayer2(e.target.value)} className={inputClass} />
          </FormField>
        )}

        {levels.length > 0 && isDoubles && (
          <FormField label="Player 2 level" hint="Optional">
            <LevelButtons levels={levels} value={chosen2} onChange={setLevel2} label="Player 2 level" />
            {pairBlocked && <p className="mt-1 text-[11px] font-semibold text-amber-700">{pairBlocked} You can still add them.</p>}
          </FormField>
        )}

        {shirtSizes && !isTeam && (
          <ShirtSizeField
            sizes={shirtSizes}
            photos={[]}
            required={false}
            isDoubles={isDoubles}
            player1={shirt1}
            player2={shirt2}
            onPlayer1={setShirt1}
            onPlayer2={setShirt2}
          />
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
            {addedCount} {isTeam ? (addedCount > 1 ? 'teams' : 'team') : addedCount > 1 ? 'players' : 'player'} added — approved automatically.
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
            {saving ? 'Adding…' : isTeam ? 'Add team' : 'Add player'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

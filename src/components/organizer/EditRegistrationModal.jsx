import { useEffect, useState } from 'react';
import { UserCog } from 'lucide-react';
import Modal from '../ui/Modal';
import FormField, { inputClass } from '../ui/FormField';
import Select from '../ui/Select';
import ProfileLinkField from '../ui/ProfileLinkField';
import { isValidProfileUrl, normalizeProfileUrl } from '../../utils/socialProfile';
import { blockedOf, blockedPairMessage, entryLevels, playerLevel } from '../../utils/partnerLevels';
import LevelButtons from './LevelButtons';
import TeamRosterEditor from '../teams/TeamRosterEditor';
import { isTeamEvent, normalizeRoster, rosterMax, rosterProblems, starterRoster, TEAM_MIN } from '../../utils/teamRoster';

// The saved roster as editor rows: at least the 4 starter rows.
function rosterRowsOf(registration) {
  const saved = normalizeRoster(registration.roster);
  return saved.length >= TEAM_MIN ? saved : [...saved, ...starterRoster().slice(saved.length)];
}

function isDoublesFormat(matchType) {
  return /doubles/i.test(matchType || '');
}

// inBracket: already placed in a bracket. Changing the category here would
// leave their team behind in the old bracket, so that goes through Transfer
// category instead (which moves the team and its matches too).
// shirtSizes: the sizes the event offers, when it asks for T-shirt sizes
// (null otherwise, and the size fields aren't shown).
export default function EditRegistrationModal({ registration, categories, inBracket = false, shirtSizes = null, onSave, onClose }) {
  const [categoryId, setCategoryId] = useState(registration.category_id);
  const [player1, setPlayer1] = useState(registration.player_name);
  const [player2, setPlayer2] = useState(registration.player2_name || '');
  const [email, setEmail] = useState(registration.player_email || '');
  const [phone, setPhone] = useState(registration.phone || '');
  const [clubName, setClubName] = useState(registration.club_name || '');
  const [address, setAddress] = useState(registration.address || '');
  const [profile1, setProfile1] = useState(registration.player_social_url || '');
  const [profile2, setProfile2] = useState(registration.player2_social_url || '');
  const [shirt1, setShirt1] = useState(registration.player1_shirt_size || '');
  const [shirt2, setShirt2] = useState(registration.player2_shirt_size || '');
  const [rating, setRating] = useState(registration.player_rating == null ? '' : String(registration.player_rating));
  const [level, setLevel] = useState(registration.player_level || '');
  const [level2, setLevel2] = useState(registration.player2_level || '');
  const [rosterRows, setRosterRows] = useState(() => rosterRowsOf(registration));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCategoryId(registration.category_id);
    setPlayer1(registration.player_name);
    setPlayer2(registration.player2_name || '');
    setEmail(registration.player_email || '');
    setPhone(registration.phone || '');
    setClubName(registration.club_name || '');
    setAddress(registration.address || '');
    setProfile1(registration.player_social_url || '');
    setProfile2(registration.player2_social_url || '');
    setShirt1(registration.player1_shirt_size || '');
    setShirt2(registration.player2_shirt_size || '');
    setRating(registration.player_rating == null ? '' : String(registration.player_rating));
    setLevel(registration.player_level || '');
    setLevel2(registration.player2_level || '');
    setRosterRows(rosterRowsOf(registration));
  }, [registration]);

  const selectedCategory = categories.find((c) => c.id === categoryId);
  // Random partner: one player per entry, with their own rating. Skill
  // levels (when the category has them) are per player: two on a pair.
  const isRandomPartner = Boolean(selectedCategory?.random_partner);
  const levels = entryLevels(selectedCategory);
  // The level as one of this category's names; a level the category no
  // longer has (or one from another category) shows as "No level yet".
  const chosenLevel = playerLevel({ player_level: level }, levels) || '';
  const levelChanged = chosenLevel.toLowerCase() !== (registration.player_level || '').toLowerCase();
  const isDoubles = isDoublesFormat(selectedCategory?.match_type) && !isRandomPartner;
  const chosenLevel2 = isDoubles ? playerLevel({ player_level: level2 }, levels) || '' : '';
  const level2Changed = chosenLevel2.toLowerCase() !== (registration.player2_level || '').toLowerCase();
  const pairBlocked = isDoubles ? blockedPairMessage(blockedOf(selectedCategory, levels), chosenLevel, chosenLevel2) : '';
  // Team Event: the team name and its players. The organizer can always
  // change players, even after the team has started playing.
  const isTeam = isTeamEvent(selectedCategory);
  const teamMax = rosterMax(selectedCategory);
  const rosterBlocker = isTeam ? rosterProblems(rosterRows, teamMax).find((p) => /twice|at most/.test(p)) : '';
  const ratingValue = rating.trim() === '' ? null : Number(rating);
  const ratingOk = ratingValue == null || (Number.isFinite(ratingValue) && ratingValue >= 0 && ratingValue <= 10);

  const handleSave = async () => {
    if (!player1.trim()) return;
    if (isDoubles && !player2.trim()) return;
    if (!canSave) return;
    setSaving(true);
    try {
      await onSave({
        category_id: categoryId,
        player_name: player1.trim(),
        player2_name: isDoubles ? player2.trim() : null,
        player_email: email.trim() || null,
        phone: phone.trim() || null,
        club_name: clubName.trim() || null,
        address: address.trim() || null,
        player_social_url: normalizeProfileUrl(profile1),
        player2_social_url: isDoubles ? normalizeProfileUrl(profile2) : null,
        ...(isRandomPartner || registration.player_rating != null ? { player_rating: ratingValue == null ? null : Math.round(ratingValue * 100) / 100 } : {}),
        ...(levels.length && levelChanged ? { player_level: chosenLevel || null } : {}),
        ...(levels.length && isDoubles && level2Changed ? { player2_level: chosenLevel2 || null } : {}),
        ...(shirtSizes && !isTeam ? { player1_shirt_size: shirt1 || null, player2_shirt_size: isDoubles ? shirt2 || null : null } : {}),
        ...(isTeam ? { roster: normalizeRoster(rosterRows) } : {}),
      });
    } finally {
      setSaving(false);
    }
  };

  const canSave = !rosterBlocker && ratingOk && player1.trim() && (!isDoubles || player2.trim()) && isValidProfileUrl(profile1) && (!isDoubles || isValidProfileUrl(profile2));

  return (
    <Modal open onClose={onClose} title={isTeam ? 'Edit team' : 'Edit registration'} icon={UserCog} maxWidth="max-w-lg">
      <div className="flex flex-col gap-4">
        <FormField label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} disabled={inBracket} className={`${inputClass} disabled:bg-ink-50 disabled:text-ink-500`}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.random_partner ? 'random partner' : c.match_type})
              </option>
            ))}
          </Select>
          {inBracket && (
            <p className="mt-1 text-[11px] text-ink-500">Already in a bracket. Use Transfer category to move them with their matches.</p>
          )}
          {selectedCategory?.id !== registration.category_id && (
            <p className="mt-1 text-[11px] font-semibold text-amber-700">
              {registration.partner_registration_id
                ? 'Moving this player to another category. Their drawn partner is left without a partner, so redraw partners in both categories.'
                : isRandomPartner
                  ? 'Moving this player to a different category.'
                  : 'Moving this pair to a different category.'}
            </p>
          )}
        </FormField>

        <FormField label={isTeam ? 'Team name' : isDoubles ? 'Player 1 name' : 'Player name'}>
          <input value={player1} onChange={(e) => setPlayer1(e.target.value)} className={inputClass} />
        </FormField>

        {isTeam && (
          <TeamRosterEditor
            value={rosterRows}
            onChange={setRosterRows}
            max={teamMax}
            shirtSizes={shirtSizes}
            error={rosterBlocker || undefined}
            idPrefix="edit-roster"
          />
        )}

        {levels.length > 0 && (
          <FormField
            label={isDoubles ? 'Player 1 level' : 'Skill level'}
            hint={isDoubles ? undefined : 'The level this player plays at. Partners are drawn using your level rules.'}
          >
            <LevelButtons levels={levels} value={chosenLevel} onChange={setLevel} label={isDoubles ? 'Player 1 level' : 'Skill level'} />
            {!chosenLevel && <p className="mt-1 text-[11px] font-semibold text-amber-700">No level yet. Tap one.</p>}
            {chosenLevel && levelChanged && registration.partner_registration_id && (
              <p className="mt-1 text-[11px] font-semibold text-amber-700">Partners are already drawn. Check the draw on the Brackets page after saving.</p>
            )}
          </FormField>
        )}

        {isDoubles && (
          <FormField label="Player 2 name">
            <input value={player2} onChange={(e) => setPlayer2(e.target.value)} className={inputClass} />
          </FormField>
        )}

        {levels.length > 0 && isDoubles && (
          <FormField label="Player 2 level">
            <LevelButtons levels={levels} value={chosenLevel2} onChange={setLevel2} label="Player 2 level" />
            {!chosenLevel2 && <p className="mt-1 text-[11px] font-semibold text-amber-700">No level yet. Tap one.</p>}
            {pairBlocked && <p className="mt-1 text-[11px] font-semibold text-amber-700">{pairBlocked} You can still save.</p>}
          </FormField>
        )}

        {isRandomPartner && (
          <FormField label="Rating" hint="Optional, e.g. 3.25. Used to balance partners." error={ratingOk ? undefined : 'Enter a rating between 0 and 10.'}>
            <input value={rating} onChange={(e) => setRating(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" placeholder="e.g. 3.25" className={inputClass} />
          </FormField>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="Email" hint="Optional">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Phone">
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Club name">
            <input value={clubName} onChange={(e) => setClubName(e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Address">
            <input value={address} onChange={(e) => setAddress(e.target.value)} className={inputClass} />
          </FormField>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ProfileLinkField label={isTeam ? 'Captain’s profile link' : isDoubles ? 'Player 1 profile link' : 'Profile link'} value={profile1} onChange={setProfile1} hint="Facebook or other social media" />
          {isDoubles && <ProfileLinkField label="Player 2 profile link" value={profile2} onChange={setProfile2} hint="Facebook or other social media" />}
        </div>

        {shirtSizes && !isTeam && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {[
              [isDoubles ? 'Player 1 T-shirt size' : 'T-shirt size', shirt1, setShirt1],
              ...(isDoubles ? [['Player 2 T-shirt size', shirt2, setShirt2]] : []),
            ].map(([label, value, set]) => (
              <FormField key={label} label={label}>
                <Select value={value} onChange={(e) => set(e.target.value)} className={inputClass}>
                  <option value="">No size</option>
                  {/* Keep a size the event no longer offers, so editing doesn't drop it. */}
                  {[...shirtSizes, ...(value && !shirtSizes.includes(value) ? [value] : [])].map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </Select>
              </FormField>
            ))}
          </div>
        )}

        <div className="mt-2 flex justify-end gap-2.5">
          <button onClick={onClose} className="rounded-full px-4 py-2 text-sm font-semibold text-ink-600 transition hover:bg-ink-100">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!canSave || saving}
            className="rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

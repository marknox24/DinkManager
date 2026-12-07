import { useState } from 'react';
import FormField, { inputClass, invalidInputClass } from './FormField';
import { isValidProfileUrl, PROFILE_URL_MAX } from '../../utils/socialProfile';

// One player's Facebook or social media profile link. The problem with a
// link only shows once the player has left the field, so it doesn't nag
// mid-typing. `checkNow` is set by the form once the player has tried to
// continue: then an empty required link is flagged too.
export default function ProfileLinkField({ label, value, onChange, required = false, hint, checkNow = false }) {
  const [touched, setTouched] = useState(false);
  const badLink = (touched || checkNow) && !isValidProfileUrl(value);
  const missing = checkNow && required && !value.trim();
  const error = badLink ? 'Paste the full profile link, for example facebook.com/yourname.' : missing ? 'Add this player’s profile link.' : null;
  return (
    <FormField label={label} required={required} hint={hint} error={error}>
      <input
        type="url"
        inputMode="url"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={PROFILE_URL_MAX}
        placeholder="facebook.com/yourname"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setTouched(true)}
        aria-invalid={Boolean(error)}
        className={`${inputClass} ${error ? invalidInputClass : ''}`}
      />
    </FormField>
  );
}

import { useState } from 'react';
import { ClipboardList, ImagePlus, Shirt } from 'lucide-react';
import { getEventMediaUrl, updateEvent, uploadEventMedia } from '../../data/eventsApi';
import { useToast } from '../../context/ToastContext';
import Switch from '../ui/Switch';
import ImageDropzone from '../ui/ImageDropzone';
import { ALL_SHIRT_SIZES, MAX_SHIRT_PHOTOS, offeredShirtSizes } from '../../utils/shirtSizes';
import { MAX_UPLOAD_LABEL } from '../../utils/uploadLimits';

function SettingRow({ title, description, checked, onChange, disabled }) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl bg-ink-50 px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-ink-800">{title}</div>
        <div className="text-xs text-ink-500">{description}</div>
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function Card({ icon: Icon, title, subtitle, children }) {
  return (
    <div className="rounded-2xl border border-ink-100 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
          <Icon size={17} strokeWidth={2.3} />
        </span>
        <div>
          <h2 className="font-display text-base font-bold text-ink-900">{title}</h2>
          <p className="text-xs text-ink-500">{subtitle}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

// Settings > Registration: which details the public registration form
// requires, and the optional T-shirt size question with photos of the shirt.
export default function RegistrationSettingsPanel({ event, onSaved, disabled = false }) {
  const { pushToast } = useToast();
  const [saving, setSaving] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState(null);
  const sizes = offeredShirtSizes(event);
  const photos = event.shirt_photos || [];

  const save = async (patch, message) => {
    setSaving(true);
    try {
      onSaved(await updateEvent(event.id, patch));
      if (message) pushToast(message, 'success');
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggleSize = (size) => {
    const next = sizes.includes(size) ? sizes.filter((s) => s !== size) : [...sizes, size];
    if (next.length === 0) {
      pushToast('Offer at least one size.', 'error');
      return;
    }
    save({ shirt_sizes: ALL_SHIRT_SIZES.filter((s) => next.includes(s)) });
  };

  const uploadPhoto = async (slot, file) => {
    setUploadingSlot(slot);
    try {
      const { path } = await uploadEventMedia(event.id, file);
      const next = [...photos];
      next[slot] = path;
      await save({ shirt_photos: next.filter(Boolean).slice(0, MAX_SHIRT_PHOTOS) }, 'Photo added');
    } catch (e) {
      pushToast(e.message, 'error');
    } finally {
      setUploadingSlot(null);
    }
  };

  const removePhoto = (slot) => save({ shirt_photos: photos.filter((_, i) => i !== slot) }, 'Photo removed');

  const locked = disabled || saving;
  // Filled photos, then one empty slot to add the next (up to the limit).
  const slots = photos.length < MAX_SHIRT_PHOTOS ? [...photos, null] : photos;

  return (
    <div className="flex flex-col gap-5">
      <Card
        icon={ClipboardList}
        title="Required information"
        subtitle="Switched on, players must fill it in. Switched off, it isn't on the registration form at all. Player names and phone number are always asked."
      >
        <div className="flex flex-col gap-2">
          <SettingRow
            title="Email address"
            description={event.require_email !== false ? 'Required. Players can’t register without one.' : 'Off. Not shown on the registration form.'}
            checked={event.require_email !== false}
            onChange={(on) => save({ require_email: on }, on ? 'Email is now required' : 'Email is no longer asked')}
            disabled={locked}
          />
          <SettingRow
            title="ID photo"
            description={
              event.require_id_photo !== false
                ? 'Required for each player (player 1 and player 2 on a doubles entry).'
                : 'Off. Not shown on the registration form.'
            }
            checked={event.require_id_photo !== false}
            onChange={(on) => save({ require_id_photo: on }, on ? 'ID photos are now required' : 'ID photos are no longer asked')}
            disabled={locked}
          />
          <SettingRow
            title="Facebook or social media profile"
            description={
              event.require_social_profile ? 'Required. Each player must link a public profile.' : 'Off. Not shown on the registration form.'
            }
            checked={Boolean(event.require_social_profile)}
            onChange={(on) => save({ require_social_profile: on }, on ? 'Profile link is now required' : 'Profile link is no longer asked')}
            disabled={locked}
          />
        </div>
      </Card>

      <Card icon={Shirt} title="T-shirt size" subtitle="Ask each player for their shirt size, and show them the shirt and size chart.">
        <div className="flex flex-col gap-2">
          <SettingRow
            title="Ask for T-shirt size"
            description={event.ask_shirt_size ? 'Shown on the registration form for every player.' : 'Off. The registration form doesn’t ask.'}
            checked={Boolean(event.ask_shirt_size)}
            onChange={(on) => save({ ask_shirt_size: on }, on ? 'Players will be asked for their T-shirt size' : 'T-shirt size question turned off')}
            disabled={locked}
          />
          {event.ask_shirt_size && (
            <SettingRow
              title="Size is required"
              description={event.require_shirt_size !== false ? 'Players must pick a size to register.' : 'Players may skip it.'}
              checked={event.require_shirt_size !== false}
              onChange={(on) => save({ require_shirt_size: on })}
              disabled={locked}
            />
          )}
        </div>

        {event.ask_shirt_size && (
          <>
            <h3 className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-wide text-ink-500">Sizes offered</h3>
            <div className="flex flex-wrap gap-1.5">
              {ALL_SHIRT_SIZES.map((size) => {
                const on = sizes.includes(size);
                return (
                  <button
                    key={size}
                    type="button"
                    onClick={() => toggleSize(size)}
                    disabled={locked}
                    aria-pressed={on}
                    className={`min-w-11 rounded-full px-3 py-1.5 text-xs font-bold transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-60 ${
                      on ? 'bg-brand-600 text-white shadow-sm' : 'bg-white text-ink-500 ring-1 ring-ink-200 hover:text-ink-800'
                    }`}
                  >
                    {size}
                  </button>
                );
              })}
            </div>

            <h3 className="mb-1 mt-5 text-[11px] font-bold uppercase tracking-wide text-ink-500">Shirt photos</h3>
            <p className="mb-2.5 text-xs text-ink-500">
              The shirt design and a size chart, shown to players above the size question. Up to {MAX_SHIRT_PHOTOS} photos · {MAX_UPLOAD_LABEL} each.
            </p>
            <div className="grid grid-cols-3 gap-2.5">
              {slots.map((path, slot) => (
                <ImageDropzone
                  key={path || `empty-${slot}`}
                  imagePath={path}
                  getUrl={getEventMediaUrl}
                  onUpload={(file) => uploadPhoto(slot, file)}
                  uploading={uploadingSlot === slot}
                  onRemove={disabled ? undefined : () => removePhoto(slot)}
                  className="aspect-square w-full"
                  emptyIcon={ImagePlus}
                  emptyLabel="Add photo"
                />
              ))}
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

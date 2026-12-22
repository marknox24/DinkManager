// Small copies of event posters for list cards. A poster is saved at up to
// 1920 px, but cards show it about 360 px wide, so the Tournaments list used
// to download several MB of posters to draw a row of small cards.
//
// The small copy sits next to the poster at a path derived from the poster's
// own path, so no database column is needed: `<event>/<name>.jpg` →
// `<event>/thumbs/<name>.webp`. Older posters have no small copy until one is
// made (see useCoverThumbBackfill), so every card falls back to the full
// poster when the small copy isn't there.

export const COVER_THUMB_WIDTH = 720; // ~360 px cards on a 2x screen
export const COVER_THUMB_QUALITY = 0.75;

export function coverThumbPath(path) {
  if (!path || typeof path !== 'string') return null;
  const slash = path.lastIndexOf('/');
  if (slash <= 0 || slash === path.length - 1) return null;
  const dir = path.slice(0, slash);
  const name = path.slice(slash + 1);
  // Already a small copy (or a nested path we didn't make): leave it alone.
  if (dir.endsWith('/thumbs') || dir.includes('/')) return null;
  const base = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
  return `${dir}/thumbs/${base}.webp`;
}

// Width/height for the small copy: bound by width (cards crop the height),
// never upscaled.
export function thumbSize(width, height, maxWidth = COVER_THUMB_WIDTH) {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, maxWidth / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

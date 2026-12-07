// The one upload size limit for every file the app stores. Storage refuses
// anything bigger too (file_size_limit on the buckets, see
// supabase/add_registration_settings.sql); this checks first so people get a
// clear message instead of a storage error. Photos are shrunk before this
// check (utils/imageCompression.js), so a big phone photo normally passes.
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_LABEL = 'Max 2 MB';

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function uploadTooLargeMessage(file) {
  if (!file || file.size <= MAX_UPLOAD_BYTES) return null;
  const kind = file.type?.startsWith('image/') ? 'photo' : 'file';
  return `This ${kind} is ${formatBytes(file.size)}. The limit is 2 MB — please choose a smaller ${kind}.`;
}

export function assertUploadSize(file) {
  const message = uploadTooLargeMessage(file);
  if (message) throw new Error(message);
}

// The dashboard switches itself to a newly deployed build (see
// hooks/useAutoUpdate). This guard lets it try that once per build per tab
// session: if the service worker can't install the new build (offline, a
// failed fetch), the reload comes back on the old build, and trying again
// would reload forever. After one try the dashboard only shows its
// "Update now" banner for that build.

const KEY = 'dm_auto_update_tried';

// `build` identifies the live build (its build time, else its version).
// `storage` is sessionStorage, passed in so tests can use a stub.
export function shouldAutoUpdate(build, storage) {
  if (!build) return false;
  try {
    return storage.getItem(KEY) !== build;
  } catch {
    // No session storage: we couldn't record the try, so never auto-reload.
    return false;
  }
}

export function markAutoUpdateTried(build, storage) {
  try {
    storage.setItem(KEY, build);
    return true;
  } catch {
    return false;
  }
}

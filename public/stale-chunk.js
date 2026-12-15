// DM-STALE-CHUNK
// Vercel serves this file in place of a page file (/assets/*.js) that no
// longer exists (see the rewrite in vercel.json). That happens to a returning
// visitor right after a deploy: on a slow connection their phone's service
// worker gives up on the network and shows its saved copy of the previous
// build, which then asks for that build's page files - deleted by the
// deploy. Before this file existed that was a 404 and the "Something went
// wrong" screen on every refresh until the new version finished downloading
// in the background.
//
// Instead this shows "Loading the latest version", waits for the new service
// worker to finish installing and take over, then reloads onto the new build.
// It never imports anything (the app's own files may be the missing ones) and
// uses no build step, so it runs as-is on every phone. It gives up after 3 tries in 5
// minutes and shows a Reload button, so it can never loop.

const TRIES_KEY = 'dm_stale_chunk_tries';
const TRY_WINDOW_MS = 5 * 60 * 1000;
const MAX_TRIES = 3;
const WAIT_FOR_UPDATE_MS = 90 * 1000;

function recentTries() {
  try {
    const list = JSON.parse(sessionStorage.getItem(TRIES_KEY) || '[]');
    return Array.isArray(list) ? list.filter((t) => Date.now() - t < TRY_WINDOW_MS) : [];
  } catch {
    return [];
  }
}

function recordTry(list) {
  try {
    sessionStorage.setItem(TRIES_KEY, JSON.stringify(list.concat(Date.now())));
    return true;
  } catch {
    return false;
  }
}

function overlay(message, withButton) {
  let box = document.getElementById('dm-stale-chunk');
  if (!box) {
    box = document.createElement('div');
    box.id = 'dm-stale-chunk';
    box.setAttribute('role', 'status');
    box.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;background:#f3f6f8;font:600 15px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#334155;text-align:center';
    document.body.appendChild(box);
  }
  box.textContent = '';
  const text = document.createElement('p');
  text.style.margin = '0';
  text.textContent = message;
  box.appendChild(text);
  if (withButton) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Reload';
    button.style.cssText = 'border:0;border-radius:999px;padding:10px 22px;background:#4f46e5;color:#fff;font:700 14px system-ui,sans-serif;cursor:pointer';
    button.onclick = () => {
      try {
        sessionStorage.removeItem(TRIES_KEY);
      } catch {
        // Nothing to clear.
      }
      window.location.reload();
    };
    box.appendChild(button);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until no newer service worker is still downloading, nudging a
// waiting one to take over. Returns early when there's nothing to wait for.
async function waitForNewVersion() {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => null);
  if (!reg) return;
  await reg.update().catch(() => {});
  const deadline = Date.now() + WAIT_FOR_UPDATE_MS;
  while (Date.now() < deadline) {
    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    if (!reg.installing && !reg.waiting) return;
    await sleep(1000);
  }
}

async function recover() {
  // A browser that cached this stand-in under a file name that has since
  // come back (a deploy that was rolled back) refreshes it here; if the real
  // file is there now, a reload picks it up.
  try {
    const res = await fetch(import.meta.url, { cache: 'reload' });
    const body = res.ok ? await res.text() : '';
    if (body && body.indexOf('DM-STALE-CHUNK') === -1) {
      window.location.reload();
      return;
    }
  } catch {
    // Offline: carry on with the normal path below.
  }
  const tries = recentTries();
  if (tries.length >= MAX_TRIES || !recordTry(tries)) {
    overlay('DinkManager could not finish updating. Check your connection, then tap Reload.', true);
    return;
  }
  overlay('Loading the latest version of DinkManager…', false);
  await waitForNewVersion();
  window.location.reload();
}

if (!window.__dmStaleChunk) {
  window.__dmStaleChunk = true;
  recover();
}

// The app loads its pages with React.lazy, which expects a component here.
export default function StaleChunk() {
  return null;
}

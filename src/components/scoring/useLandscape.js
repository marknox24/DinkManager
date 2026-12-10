import { useEffect, useState } from 'react';

const isPortrait = () => typeof window !== 'undefined' && window.matchMedia?.('(orientation: portrait)').matches;

// Courtside scoring runs sideways. lockLandscape() asks for fullscreen and a
// landscape lock (Android Chrome); where that isn't allowed (iPhone) it does
// nothing and the screen just asks the umpire to rotate the phone.
export async function lockLandscape() {
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
  } catch {
    /* not allowed */
  }
  try {
    await window.screen?.orientation?.lock?.('landscape');
  } catch {
    /* not supported */
  }
}

export function unlockLandscape() {
  try {
    window.screen?.orientation?.unlock?.();
  } catch {
    /* ignore */
  }
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

export function usePortrait() {
  const [portrait, setPortrait] = useState(isPortrait);
  useEffect(() => {
    const mq = window.matchMedia?.('(orientation: portrait)');
    if (!mq) return undefined;
    const onChange = () => setPortrait(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return portrait;
}

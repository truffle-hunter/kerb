// Keep the screen on while on shift (Screen Wake Lock; ADR 0010). Off unless the driver turns it on, and held only
// while a shift is on, so a phone left in the cradle after the shift ends can sleep.
let lock = null, wanted = false;

async function acquire() {
  if (!wanted || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try { // a released lock is no lock (iOS releases it on hide), and only its own sentinel can clear it: an old
    const l = await navigator.wakeLock.request('screen'); // sentinel's late release must not orphan a newer lock
    // asked for while it took: the shift ended (Kerb back from the nav app ends an idle shift), or another return got
    // one first; keeping it would hold the screen on with no shift (C3 final review)
    if (!wanted || (lock && !lock.released)) { l.release(); return; }
    lock = l;
    l.addEventListener('release', () => { if (lock === l) lock = null; });
  } catch (e) { /* refused: whatever lock is held stays held, and stays releasable */ }
}

document.addEventListener('visibilitychange', () => { if (wanted && (!lock || lock.released)) acquire(); });

export async function setKeepAwake(on) {
  wanted = on;
  if (on) await acquire();
  else if (lock) { await lock.release(); lock = null; }
}
export const wakeSupported = () => 'wakeLock' in navigator;
export const awakeHeld = () => !!lock; // for tests and the phone check

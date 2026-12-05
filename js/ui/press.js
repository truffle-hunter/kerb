// The press gate (ADR 0020): while a finger is down, a render only marks a paint as due, so the button under the
// finger is never replaced and the tap reaches it. It opens on a primary pointerdown (button 0 for a mouse) and closes:
// on the click, before its handler runs (that handler's own render paints at once; a paint still due is flushed right
// after the click); on pointercancel and when the page is hidden, at once; 400 ms after a pointerup that no click
// followed; and 10 s after the press at the latest, so a lost release can only delay a paint, never freeze the advice.
// Timers are injected so the rules run in node.
export function pressGate({ paint, setTimer, clearTimer, upMs = 400, capMs = 10000 }) {
  let held = false, due = false, upT = null, capT = null;
  const stop = () => {
    held = false;
    if (upT !== null) clearTimer(upT);
    if (capT !== null) clearTimer(capT);
    upT = capT = null;
  };
  const flush = () => { if (due) { due = false; paint(); } };
  const release = () => { stop(); flush(); };
  return {
    request() {
      if (held) { due = true; return false; }
      due = false;
      paint();
      return true;
    },
    down(e) {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      held = true;
      if (upT !== null) { clearTimer(upT); upT = null; }
      if (capT !== null) clearTimer(capT);
      capT = setTimer(release, capMs);
    },
    up(e) {
      if (!held || !e.isPrimary) return;
      if (upT !== null) clearTimer(upT);
      upT = setTimer(release, upMs);
    },
    click() {
      if (!held) return;
      stop();
      if (due) setTimer(flush, 0);
    },
    cancel() { if (held) release(); },
    hidden() { if (held) release(); },
    get held() { return held; },
  };
}

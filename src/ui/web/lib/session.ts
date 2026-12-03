/**
 * Roadmap 9.2: the signal that the dashboard's session ended — the passphrase
 * changed, the cookie expired, another tab locked it. Any request can find
 * out; the passphrase gate in the shell is the one listener, and brings the
 * login screen back.
 */
const LOCKED = "isitdown:locked";

export function announceLocked(): void {
  window.dispatchEvent(new Event(LOCKED));
}

export function onLocked(listener: () => void): () => void {
  window.addEventListener(LOCKED, listener);
  return () => window.removeEventListener(LOCKED, listener);
}

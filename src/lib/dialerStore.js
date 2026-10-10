// Tiny pub/sub so any component can ask the floating Dialer to open with a
// pre-filled number — instead of triggering the browser's tel: protocol.
const listeners = new Set();

export function requestDialer(number = "", autoDial = false) {
  listeners.forEach((l) => l(number, autoDial));
}

export function subscribeDialer(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
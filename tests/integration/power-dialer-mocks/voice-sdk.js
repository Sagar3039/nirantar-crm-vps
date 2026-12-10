// Stand-in for the Twilio Voice SDK (power-dialer.integration.mjs): records the calls; the test fires their events.
export const calls = [];
class Emitter {
  constructor() { this.handlers = {}; }
  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); return this; }
  emit(ev, arg) { for (const fn of this.handlers[ev] || []) fn(arg); }
}
class Call extends Emitter {
  constructor(params) {
    super();
    this.params = params;
    this.parameters = { CallSid: `CA${String(calls.length + 1).padStart(32, "0")}` };
    this.muted = false;
    this.ended = false;
  }
  status() { return this.ended ? "closed" : "ringing"; }
  mute(on) { this.muted = on; }
  isMuted() { return this.muted; }
  disconnect() { if (this.ended) return; this.ended = true; this.emit("disconnect", this); } // at once, as the worst case
  getRemoteStream() { return null; }
  sendDigits() {}
}
export class Device extends Emitter {
  async connect({ params }) { const c = new Call(params); calls.push(c); return c; }
  destroy() { const c = calls[calls.length - 1]; c?.disconnect(); }
  async register() {}
}

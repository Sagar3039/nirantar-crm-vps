/**
 * VPS stand-in for Firebase-only modules (email.js, twilioMessaging.js, automation/emit.js, ...) that vendored files
 * require lazily on code paths the VPS replaces with injected dependencies. Any use throws a clear error.
 */
"use strict";
module.exports = new Proxy({}, {
  get(_t, name) {
    if (name === "__esModule" || typeof name === "symbol") return undefined;
    return () => {
      throw new Error(`${String(name)}: this Firebase module is not used on the VPS (the module passes its own dependency).`);
    };
  },
});

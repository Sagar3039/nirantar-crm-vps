/** VPS stand-in for firebase-functions/v2/scheduler: onSchedule returns the handler (the VPS worker runs the sweeps). */
"use strict";
const onSchedule = (a, b) => (typeof a === "function" ? a : b);
module.exports = { onSchedule };

/** VPS stand-in for firebase-functions/logger (console). */
"use strict";
module.exports = {
  debug: (...a) => console.debug(...a),
  info: (...a) => console.info(...a),
  log: (...a) => console.log(...a),
  warn: (...a) => console.warn(...a),
  error: (...a) => console.error(...a),
};

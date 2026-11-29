/** VPS stand-in for firebase-functions/v2/https: HttpsError (same codes), and onCall / onRequest that just return the handler. */
"use strict";
class HttpsError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
const pick = (a, b) => (typeof a === "function" ? a : b);
const trigger = (a, b) => pick(a, b);
module.exports = { HttpsError, onCall: (a, b) => pick(a, b), onRequest: (a, b) => pick(a, b), onDocumentCreated: trigger, onDocumentWritten: trigger, onDocumentUpdated: trigger };

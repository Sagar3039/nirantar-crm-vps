/** VPS stand-in for functions/src/lib/audit.js writeAudit(entry): the API's audit log (src/admin/audit.js). Never throws. */
"use strict";
const { rt } = require("./runtime.cjs");

async function writeAudit(entry) {
  try {
    if (!rt.impl.writeAudit) return null;
    return await rt.impl.writeAudit(entry);
  } catch (err) {
    console.warn("[audit] entry not written:", err?.message);
    return null;
  }
}

module.exports = { writeAudit };

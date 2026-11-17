/**
 * Documents & Contracts service: the send / sign / sweep modules over one shared context (./context.js).
 * createDocumentsService(overrides) builds it with replaceable dependencies (tests); getService() is the lazily built
 * production instance shared by the callables, the public endpoint, the daily job and the workflow action.
 */
const { createContext } = require("./context");
const { createSending } = require("./send");
const { createSigning } = require("./sign");
const { createSweep } = require("./sweep");
const { createPublicHandler } = require("./public");

function createDocumentsService(overrides = {}) {
  const ctx = createContext(overrides);
  const sending = createSending(ctx);
  const signing = createSigning(ctx);
  const sweeping = createSweep(ctx, sending);
  const service = { ...sending, ...signing, ...sweeping, ctx };
  service.http = createPublicHandler(service, { rateLimit: (...a) => ctx.dep("rateLimit")(...a) });
  return service;
}

let instance = null;
const getService = () => (instance ||= createDocumentsService());

module.exports = { createDocumentsService, getService };

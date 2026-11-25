/**
 * A sub-account's email service for tests: stands in for lib/emailSender.js resolveSender (through lib/volumeEmail.js),
 * without AWS, SendGrid or waiting.
 *
 *   const service = fakeSender({ fromName: "Sub One Team" });   installs it
 *   service.set({ ready: false, problem: "..." })               what resolveSender answers from now on
 *   service.sent / service.asked                                what was sent through sender.send / asked of resolveSender
 *   service.onSend = async (message) => { throw ... }           called before each send
 *   service.waits                                               the pauses the loops asked for (ms)
 */
const volume = require("../../src/lib/volumeEmail");

const READY = { ready: true, problem: null, provider: "ses", account: "platform", managed: true, fromEmail: "team@subone.com", fromName: "Sub One Team", replyTo: null, settings: {} };

function fakeSender(initial = {}) {
  let state = { ...READY, ...initial };
  const service = {
    sent: [], asked: [], waits: [], onSend: null,
    set(over) { state = { ...state, ...over }; },
    reset(over = {}) {
      state = { ...READY, ...initial, ...over };
      service.sent.length = 0;
      service.asked.length = 0;
      service.waits.length = 0;
      service.onSend = null;
    },
  };
  volume.deps.resolveSender = async (subAccountId, opts) => {
    service.asked.push({ subAccountId, opts });
    const mine = state;
    return {
      ...mine,
      async send(message) {
        if (service.onSend) await service.onSend(message, service.sent.length);
        service.sent.push(message);
        return { id: `ses-message-${service.sent.length}`, provider: mine.provider, from: mine.fromEmail };
      },
    };
  };
  volume.deps.sleep = async (ms) => { service.waits.push(ms); };
  return service;
}

module.exports = { fakeSender };

/**
 * The workflow engine's pure decision logic, shared with the Firebase version (vendored CommonJS in ./vendor):
 *   engine  triggers, event detection, conditions, the step program, waits, time windows, formatter, goals
 *   flow    drip / time-of-day / wait-until-event / live goal helpers
 *   types   the extra action types (WhatsApp, end workflow, drip, ...)
 *   render  merge-tag rendering ({{contact.first_name}}, {{trigger.body.x}}, ...)
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const engine = require("./vendor/engine.cjs");
export const flow = require("./vendor/flow.cjs");
export const types = require("./vendor/types.cjs");
export const render = require("./vendor/templateRender.cjs");
export const contactRules = require("./vendor/contact.cjs");
export const taskRules = require("./vendor/tasks.cjs");
export const webhookRules = require("./vendor/webhooks.cjs");
export const netGuard = require("./vendor/netGuard.cjs");

export const T = engine.TRIGGER_TYPES;
export const A = engine.ACTION_TYPES;
export const X = types.EXTRA_ACTION_TYPES;

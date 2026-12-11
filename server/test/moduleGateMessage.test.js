import { test } from "node:test";
import assert from "node:assert/strict";
import { moduleGateMessage } from "../src/billing/service.js";

test("platform plan without AI names the add-on that includes it (no package on sale has it built in), never Settings → Billing", () => {
  const m = moduleGateMessage({ source: "agency", plan_name: "Unlimited" }, "ai_agents", "AI");
  assert.match(m, /^AI is not part of your agency's Unlimited plan\./);
  assert.doesNotMatch(m, /Agency Pro/, "a retired plan is never offered");
  assert.match(m, /Conversation AI add-on/);
  assert.match(m, /agency owner can contact support/);
  assert.doesNotMatch(m, /Settings/);
});

test("SaaS sub-account: the agency switched the tool off in its own plan", () => {
  const m = moduleGateMessage({ source: "saas", saas_plan_name: "Basic" }, "ai_agents", "AI");
  assert.equal(m, 'AI is switched off in the "Basic" plan your agency set up for this sub-account. Ask your agency to switch AI on for that plan.');
});

/**
 * API errors in the person's language (src/lib/serverErrorText.js, server/src/lib/errorKeys.js): apiError keeps the
 * English text when no translator is registered (node, first paint), translates by key when one is, and every key the
 * server can send has a text in every launch language.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serverErrorText, setServerErrorTranslator } from "../src/lib/serverErrorText.js";
import { apiError } from "../src/lib/contactsApiModel.js";
import { ERROR_KEYS, errorKey } from "../server/src/lib/errorKeys.js";
import { build, sample } from "../scripts/server-error-keys.mjs";

test("apiError: English without a translator; key, params and the English message are kept on the error", () => {
  setServerErrorTranslator(null);
  const e = apiError(404, { error: { code: "not-found", message: "Contact not found.", key: "contact_not_found" } });
  assert.equal(e.message, "Contact not found.");
  assert.equal(e.code, "not-found");
  assert.equal(e.key, "contact_not_found");
  assert.equal(e.serverMessage, "Contact not found.");
  assert.equal(apiError(500, {}).message, "The server answered 500.");
});

test("apiError: translated by key; unknown keys and translator failures fall back to the English message", () => {
  setServerErrorTranslator((key, params, message) => (key === "ai_too_fast" ? `Espera ${params.seconds} s` : key === "boom" ? (() => { throw new Error("x"); })() : key === "contact_not_found" ? "No se encontró el contacto." : message));
  assert.equal(apiError(404, { error: { message: "Contact not found.", key: "contact_not_found" } }).message, "No se encontró el contacto.");
  assert.equal(apiError(429, { error: { message: "You are using the AI very quickly. Wait 9 seconds and try again.", key: "ai_too_fast", params: { seconds: "9" } } }).message, "Espera 9 s");
  assert.equal(serverErrorText({ message: "Odd.", key: "boom" }), "Odd.");
  assert.equal(serverErrorText({ message: "No key here." }), "No key here.");
  assert.equal(serverErrorText(null, "fallback"), "fallback");
  setServerErrorTranslator(null);
});

test("every server error key has a text in English and Spanish, with the same placeholders", () => {
  const en = JSON.parse(readFileSync(new URL("../src/i18n/resources/en/errors/server.json", import.meta.url), "utf8"));
  const es = JSON.parse(readFileSync(new URL("../src/i18n/resources/es/errors/server.json", import.meta.url), "utf8"));
  for (const key of ERROR_KEYS) {
    assert.ok(en[key], `en: errors:server.${key}`);
    assert.ok(es[key], `es: errors:server.${key}`);
    const ph = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort().join();
    assert.equal(ph(es[key]), ph(en[key]), key);
  }
});

test("every message the server throws has a key (run node scripts/server-error-keys.mjs --write after adding one)", () => {
  const { next, added } = build();
  assert.deepEqual(added, [], "messages without a key");
  for (const msg of Object.keys(next.exact)) assert.ok(errorKey(msg), msg);
  for (const p of next.patterns) assert.ok(errorKey(sample(p.english)), p.english);
  const en = JSON.parse(readFileSync(new URL("../src/i18n/resources/en/errors/server.json", import.meta.url), "utf8"));
  for (const p of next.patterns) {
    // The pattern captures exactly the values its English text names, and they come back under those names.
    const hit = errorKey(sample(p.english));
    assert.equal(hit.key, p.key, p.english);
    assert.deepEqual(Object.keys(hit.params || {}).sort(), [...p.params].sort(), p.english);
    assert.equal(en[p.key], p.english);
  }
});

test("a thrown message gets its key and values; English text and unknown messages are untouched", () => {
  assert.deepEqual(errorKey("Contact not found."), { key: "contact_not_found" });
  assert.deepEqual(errorKey("You are using the AI very quickly. Wait 7 seconds and try again."), { key: "ai_too_fast", params: { seconds: "7" } });
  const hit = errorKey("Unknown field nickname.");
  assert.equal(hit?.params?.field, "nickname");
  assert.equal(errorKey("Something nobody ever throws."), null);
});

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
import { ERROR_KEYS } from "../server/src/lib/errorKeys.js";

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
  const en = JSON.parse(readFileSync(new URL("../src/i18n/resources/en/common.json", import.meta.url), "utf8")).errors.server;
  const es = JSON.parse(readFileSync(new URL("../src/i18n/resources/es/common.json", import.meta.url), "utf8")).errors.server;
  for (const key of ERROR_KEYS) {
    assert.ok(en[key], `en: errors.server.${key}`);
    assert.ok(es[key], `es: errors.server.${key}`);
    const ph = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort().join();
    assert.equal(ph(es[key]), ph(en[key]), key);
  }
});

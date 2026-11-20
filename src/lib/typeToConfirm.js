/**
 * The "type this to confirm" check of the shared confirm dialog (src/components/app/confirm.jsx). No imports, so node
 * tests load it directly (tests/data-rights.test.js).
 *
 * The button stays locked while a word must be typed (`word` given and not blank) and what was typed, trimmed, is not
 * that word, trimmed: the same comparison the server makes for workspace and agency names. A blank word asks for
 * nothing, so callers pass a name or, when there is none, an id (deletionConfirmWord in src/lib/dataRightsModel.js).
 */
export function typeToConfirmWord(word) {
  return word === null || word === undefined ? "" : String(word).trim();
}

export function typeToConfirmLocked(word, typed) {
  const need = typeToConfirmWord(word);
  return Boolean(need) && String(typed ?? "").trim() !== need;
}
